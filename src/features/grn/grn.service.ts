import createError from 'http-errors';
import type { InwardLineCategoriesService } from '../inward/inward.line-categories.service.js';
import { toGrn, toGrnLine, toGrnList } from './grn.dto.js';
import type { GrnLineWithPart } from './grn.repository.js';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import { createGrnRepository, grnConflictOf } from './grn.repository.js';
import { createStockRepository } from '../stock/stock.repository.js';
import { createStockService } from '../stock/stock.service.js';
import { createIqcRepository } from '../iqc/iqc.repository.js';
import type { GrnRefusal, GrnRepository } from './grn.repository.js';
import { isShelfLifeInOrder, splitMismatchMessage } from './grn.schema.js';
import type {
  AddGrnLineInput,
  CancelGrnInput,
  CreateGrnInput,
  GrnLabelsQuery,
  ListGrnsQuery,
  UpdateGrnLineInput,
} from './grn.schema.js';
import type { InwardRepository } from '../inward/inward.repository.js';
import type { Grn, GrnLine, GrnList } from './grn.types.js';
import type { FiledReportDownload } from '../../shared/pdf/report.schema.js';
import type { DocumentKindRepository } from '../document-kind/document-kind.repository.js';
import { GENERATED_DOCUMENT_KIND_CODES } from '../document-kind/document-kind.code.js';
import { ensureFiledPdf } from '../documents/documents.generated.js';
import {
  GRN_LABEL_TEMPLATE_VERSION,
  grnLabelFieldsOf,
  grnLabelLayoutFor,
} from './grn.labels.js';
import { renderGrnLabelsHtml } from './grn.labels.html.js';

/** A date-only bound means the whole day; which instant depends on which end of the range it is. */
const boundary = (value: string, end: 'from' | 'to'): Date =>
  /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}${end === 'from' ? 'T00:00:00.000Z' : 'T23:59:59.999Z'}`)
    : new Date(value);

/** Turn a repository refusal into the HTTP answer for it. The reasons are computed inside the
 *  locked transaction, so the mapping is the only part that belongs up here. */
const refusalError = (refusal: GrnRefusal) => {
  switch (refusal.reason) {
    case 'lines_not_on_inward':
      return createError(400, `Not lines of this inward: ${refusal.ids.join(', ')}`, {
        code: 'GRN_LINES_NOT_ON_INWARD',
        details: refusal.ids,
      });
    case 'already_has_grn':
      return createError(
        409,
        `${refusal.grnNumber} is still open against this receipt line. Add the carton to it, or cancel it, before creating another.`,
        { code: 'GRN_ALREADY_EXISTS', details: refusal },
      );
    case 'lines_already_received':
      return createError(
        409,
        `Line${refusal.lineNos.length === 1 ? '' : 's'} ${refusal.lineNos.join(', ')} ${
          refusal.lineNos.length === 1 ? 'is' : 'are'
        } already counted on ${refusal.grnNumbers.join(', ')} under the same lot. Use a different lot number, or cancel that GRN.`,
        { code: 'GRN_LINES_ALREADY_RECEIVED', details: refusal },
      );
  }
};

/**
 * GRN business logic. Factory + DI, like every other service here.
 *
 * Takes the inward repository as well as its own: creating a document requires the parent row's
 * state, and reading it through the same seam keeps that check in one place.
 */
export type GrnServiceDeps = {
  repo: GrnRepository;
  inwardRepo: InwardRepository;
  /**
   * The request-scoped client, so cancelling can put the status change and the stock reversal in
   * one transaction. The repository cannot own that: reversing belongs to the stock service, and
   * a repository calling a service would invert the layering.
   */
  db: DbClient;
  iqcService?: {
    generateTasksFromGrn: (
      orgId: string,
      grnId: string,
      membershipId?: string,
    ) => Promise<unknown>;
    postReceiptsForGrn: (
      orgId: string,
      grnId: string,
      membershipId: string,
    ) => Promise<{ notStockedGrnLineIds: string[] }>;
  };
  log?: Logger;
  // Resolves the kind generated label PDFs are filed under, beside the org's other documents.
  documentKinds: DocumentKindRepository;
  // The category each line is, or will be, filed under, read through its inward line.
  lineCategories?: Pick<InwardLineCategoriesService, 'forLineIds'>;
};

export const createGrnService = (deps: GrnServiceDeps) => {
  const { repo, inwardRepo, iqcService, db, log, lineCategories, documentKinds } = deps;

  /** Each line with its category, from the receipt line it documents. */
  const withCategories = async (
    orgId: string,
    lines: GrnLineWithPart[],
  ): Promise<GrnLineWithPart[]> => {
    if (!lineCategories || lines.length === 0) return lines;
    const categories = await lineCategories.forLineIds(
      orgId,
      lines.map((line) => line.inwardLineId),
    );
    return lines.map((line) => ({
      ...line,
      category: categories.get(line.inwardLineId) ?? null,
    }));
  };

  /**
   * Create a document against a receipt line, and issue it.
   *
   * A GRN documents one line, so nothing about the REST of the delivery is a reason to hold it:
   * the line's cartons go to IQC as soon as they are counted. The one exception is a mismatch the
   * clerk flagged on these very cartons (`data.discrepancies`). Those are filed with the document,
   * and it stays a draft, out of inspection, until they are resolved; resolving the last one
   * issues it (`issueHeldDrafts`).
   *
   * Deliberately does NOT mark the receipt terminal: several documents may be created against
   * one receipt, so its status is re-derived from the rows instead.
   */
  const create = async (
    orgId: string,
    inwardId: string,
    data: CreateGrnInput,
    membershipId: string,
  ): Promise<Grn> => {
    const inward = await inwardRepo.findById(orgId, inwardId);
    if (!inward) throw createError(404, 'Inward not found', { code: 'INWARD_NOT_FOUND' });
    if (inward.status === 'cancelled') {
      throw createError(409, 'Cannot create a GRN against a cancelled inward', {
        code: 'INWARD_CANCELLED',
      });
    }

    /*
     * An unresolved note blocks receiving, not just posting to stock.
     *
     * The check used to sit on `issue` alone, on the theory that a draft was the working document
     * somebody built while a note was being chased. That stopped being true when GRNs began
     * issuing themselves: the document would be created, the auto-issue would fail on this very
     * rule, and the receipt was left holding a GRN nobody could finish. Refusing at the door says
     * the same thing at the point the person can still act on it.
     */
    // Only the notes on this line, or on the delivery as a whole: a problem with another line's
    // cartons says nothing about these. The schema guarantees one line per document.
    const openNotes = await inwardRepo.findOpenDiscrepancies(
      orgId,
      inwardId,
      data.lines[0].inwardLineId,
    );
    if (openNotes.length > 0) {
      throw createError(
        409,
        `Resolve ${openNotes.join(', ')} on this receipt line before creating a GRN.`,
        { code: 'UNRESOLVED_DISCREPANCIES', details: { openDiscrepancies: openNotes } },
      );
    }

    let result;
    try {
      result = await repo.create(
        orgId,
        inwardId,
        { remarks: data.remarks ?? null, createdByMembershipId: membershipId },
        data.lines.map((line) => ({
          inwardLineId: line.inwardLineId,
          lotNumber: line.lotNumber ?? null,
          manufacturerLotCode: line.manufacturerLotCode ?? null,
          dateCode: line.dateCode ?? null,
          manufacturerVerified: line.manufacturerVerified,
          physicalConditionVerified: line.physicalConditionVerified,
          lotInformationVerified: line.lotInformationVerified,
          packagingId: line.packagingId ?? null,
          receivedQty: line.receivedQty,
          acceptedQty: line.acceptedQty ?? null,
          rejectedQty: line.rejectedQty ?? null,
          shelfLifeApplicable: line.shelfLifeApplicable ?? false,
          shelfLifeDuration: line.shelfLifeDuration ?? null,
          shelfLifeUnit: line.shelfLifeUnit ?? null,
          manufacturingDate: line.manufacturingDate
            ? new Date(line.manufacturingDate)
            : null,
          expiryDate: line.expiryDate ? new Date(line.expiryDate) : null,
        })),
        (data.discrepancies ?? []).map((note) => ({
          category: note.category,
          remarks: note.remarks ?? null,
        })),
      );
    } catch (err) {
      // Should be unreachable — the counter only moves forward and no endpoint accepts a number.
      // Named rather than swallowed so the one case that can produce it, a counter rolled back by a
      // restore, reads as a conflict instead of a 500. Same treatment as the receipt number.
      if (grnConflictOf(err) === 'grnNumber') {
        throw createError(409, 'GRN number already in use', {
          code: 'GRN_NUMBER_CONFLICT',
        });
      }
      throw err;
    }

    if ('reason' in result) throw refusalError(result);

    /*
     * The receipt moves off the gate the moment anything is counted, and to `completed` once the
     * last line is on a document with no note outstanding. Derived from the rows rather than
     * stepped, so it cannot disagree with them — see `refreshReceivingStatus`.
     */
    await inwardRepo.refreshReceivingStatus(orgId, inwardId);

    if (result.noteNumbers.length > 0) {
      log?.info(
        { orgId, grnId: result.grn.id, discrepancies: result.noteNumbers },
        'grn held as a draft by the mismatches flagged on its cartons',
      );
      // Re-read through the join so the response carries the receipt's number and the part
      // identity. `notStockedLineNos` is empty by definition: a draft has credited nothing yet.
      return get(orgId, result.grn.id);
    }

    return issueDraft(orgId, result.grn.id, membershipId);
  };

  const get = async (orgId: string, id: string): Promise<Grn> => {
    const row = await repo.findById(orgId, id);
    if (!row) throw createError(404, 'GRN not found', { code: 'GRN_NOT_FOUND' });
    return toGrn(row, await withCategories(orgId, await repo.findLines(orgId, id)));
  };

  const list = async (orgId: string, query: ListGrnsQuery): Promise<GrnList> => {
    const { rows, total } = await repo.list(orgId, {
      q: query.q,
      status: query.status,
      inwardId: query.inwardId,
      createdFrom: query.createdFrom ? boundary(query.createdFrom, 'from') : undefined,
      createdTo: query.createdTo ? boundary(query.createdTo, 'to') : undefined,
      sort: query.sort,
      limit: query.limit,
      offset: query.offset,
    });

    return toGrnList(rows, { total, limit: query.limit, offset: query.offset });
  };

  /**
   * Move a draft to `issued`, open its IQC tasks, and receive its packages into stock at
   * `quarantine`. The checks a caller must pass come first; this is only the transition.
   *
   * The repository makes the status part of its WHERE, so a null result means the row is no
   * longer a draft (a concurrent issue or cancel won).
   *
   * The tasks and the receipt run AFTER the status change and outside its transaction, and a
   * failure in either does not undo the issue: both are idempotent and both are retried — the
   * tasks by `POST /iqc/tasks/generate-from-grn`, the receipt by the back-post at approval. The
   * failure is logged rather than swallowed, and packages whose stock did not post are named in
   * `notStockedLineNos`.
   */
  const issueDraft = async (
    orgId: string,
    id: string,
    membershipId: string,
  ): Promise<Grn> => {
    const issued = await repo.issue(orgId, id);
    if (!issued) {
      throw createError(409, `Failed to issue GRN`, { code: 'GRN_ISSUE_FAILED' });
    }

    const lines = await repo.findLines(orgId, id);
    let notStockedLineNos = lines.map((line) => line.lineNo);
    if (iqcService) {
      try {
        await iqcService.generateTasksFromGrn(orgId, id, membershipId);
        const { notStockedGrnLineIds } = await iqcService.postReceiptsForGrn(
          orgId,
          id,
          membershipId,
        );
        const skipped = new Set(notStockedGrnLineIds);
        notStockedLineNos = lines
          .filter((line) => skipped.has(line.id))
          .map((line) => line.lineNo);
      } catch (err) {
        log?.error(
          { err, orgId, grnId: id },
          'grn issued but its iqc tasks or stock receipt failed; retry from the iqc screen',
        );
      }
    }
    const row = await repo.findById(orgId, id);
    if (!row) throw createError(404, 'GRN not found', { code: 'GRN_NOT_FOUND' });
    // Carried across from this call: only this moment knows which packages were skipped.
    return toGrn(row, await withCategories(orgId, lines), notStockedLineNos);
  };

  /**
   * Issue a draft by hand: the fallback for a draft that nothing issued automatically, such as
   * one created before GRNs issued themselves.
   */
  const issue = async (orgId: string, id: string, membershipId: string): Promise<Grn> => {
    const existing = await repo.findById(orgId, id);
    if (!existing) throw createError(404, 'GRN not found', { code: 'GRN_NOT_FOUND' });
    if (existing.status !== 'draft') {
      throw createError(
        409,
        `This GRN is ${existing.status}; only a draft can be issued`,
        {
          code: 'GRN_NOT_DRAFT',
        },
      );
    }

    // Held by the same notes that would refuse creating it: this line's, and the delivery's.
    const [firstLine] = await repo.findLines(orgId, id);
    const openDiscrepancies = await inwardRepo.findOpenDiscrepancies(
      orgId,
      existing.inwardId,
      firstLine?.inwardLineId,
    );
    if (openDiscrepancies.length > 0) {
      throw createError(
        409,
        `Cannot issue GRN to stock: its receipt line has unresolved discrepancies (${openDiscrepancies.join(', ')}). Resolve them before posting to inventory.`,
        {
          code: 'UNRESOLVED_DISCREPANCIES',
          details: { openDiscrepancies },
        },
      );
    }

    return issueDraft(orgId, id, membershipId);
  };

  /**
   * Issue every draft on a receipt that no open note holds any longer.
   *
   * Called when a note is resolved, which is what releases a GRN held by the mismatches flagged
   * on its cartons. Each draft is judged on its own line's notes, so resolving the last note on
   * line 1 issues line 1's draft while line 2's stays held. One draft failing does not stop the
   * rest; it stays a draft and can be issued by hand. Returns the numbers that were issued.
   */
  const issueHeldDrafts = async (
    orgId: string,
    inwardId: string,
    membershipId: string,
  ): Promise<string[]> => {
    const drafts = await repo.findDraftsOnInward(orgId, inwardId);
    const issued: string[] = [];
    for (const draft of drafts) {
      const openNotes = await inwardRepo.findOpenDiscrepancies(
        orgId,
        inwardId,
        draft.inwardLineId,
      );
      if (openNotes.length > 0) continue;
      try {
        await issueDraft(orgId, draft.id, membershipId);
        issued.push(draft.grnNumber);
      } catch (err) {
        log?.warn(
          { err, orgId, grnId: draft.id },
          'held grn could not be issued after its notes were resolved',
        );
      }
    }
    if (issued.length > 0) {
      log?.info(
        { orgId, inwardId, grnNumbers: issued },
        'issued grns released by resolved notes',
      );
    }
    return issued;
  };

  /**
   * Record the accepted/rejected split on one package.
   *
   * Validated against the merged row rather than the payload: sending one field leaves the other
   * as stored, so whether the pair exceeds what arrived depends on both. The DB CHECK would refuse
   * it too, but as a constraint name the caller cannot act on.
   */
  const updateLine = async (
    orgId: string,
    grnId: string,
    lineId: string,
    data: UpdateGrnLineInput,
  ): Promise<GrnLine> => {
    /**
     * State first, content second.
     *
     * Validating the body before checking that the document is a draft answers the wrong question: a
     * quantity that no longer fits the recorded verdict reports "verdict exceeds the carton" when the
     * real reason is that the document is issued and nothing about it may change. The write still
     * carries its own draft check in its WHERE, which is what makes this race-safe rather than
     * merely well-ordered.
     */
    const document = await repo.findById(orgId, grnId);
    if (!document) throw createError(404, 'GRN not found', { code: 'GRN_NOT_FOUND' });
    if (document.status !== 'draft') throw await notDraftError(orgId, grnId, 'edited');

    const current = await repo.findLine(orgId, grnId, lineId);
    if (!current)
      throw createError(404, 'GRN line not found', { code: 'GRN_LINE_NOT_FOUND' });

    /*
     * Validated against the merged row: sending one field leaves the others stored, so whether the
     * split accounts for what arrived depends on all three.
     *
     * Only when a quantity is in the patch. A carton written before the split became required can
     * still have its lot or packaging corrected; touching any quantity on it means giving the full
     * split, because accepted plus rejected must then equal what was received.
     */
    const touchesQuantities =
      data.receivedQty !== undefined ||
      data.acceptedQty !== undefined ||
      data.rejectedQty !== undefined;
    if (touchesQuantities) {
      const received = data.receivedQty ?? current.receivedQty;
      const accepted = data.acceptedQty ?? current.acceptedQty;
      const rejected = data.rejectedQty ?? current.rejectedQty;

      if (accepted === null || rejected === null) {
        throw createError(400, 'Enter both the accepted and the rejected quantity', {
          code: 'GRN_SPLIT_REQUIRED',
        });
      }
      if (accepted + rejected !== received) {
        throw createError(400, splitMismatchMessage(accepted, rejected, received), {
          code: 'GRN_SPLIT_MISMATCH',
        });
      }
    }

    // The shelf-life pair is merged the same way: changing one date is judged against the other.
    const manufacturingDate =
      data.manufacturingDate === undefined
        ? current.manufacturingDate
        : data.manufacturingDate;
    const expiryDate =
      data.expiryDate === undefined ? current.expiryDate : data.expiryDate;
    if (!isShelfLifeInOrder(manufacturingDate, expiryDate)) {
      throw createError(400, 'Expiry date must be after the manufacturing date', {
        code: 'GRN_EXPIRY_BEFORE_MANUFACTURE',
      });
    }

    const updated = await repo.updateLine(orgId, grnId, lineId, {
      ...(data.lotNumber === undefined ? {} : { lotNumber: data.lotNumber }),
      ...(data.dateCode === undefined ? {} : { dateCode: data.dateCode }),
      ...(data.manufacturerLotCode === undefined
        ? {}
        : { manufacturerLotCode: data.manufacturerLotCode }),
      ...(data.manufacturerVerified === undefined
        ? {}
        : { manufacturerVerified: data.manufacturerVerified }),
      ...(data.physicalConditionVerified === undefined
        ? {}
        : { physicalConditionVerified: data.physicalConditionVerified }),
      ...(data.lotInformationVerified === undefined
        ? {}
        : { lotInformationVerified: data.lotInformationVerified }),
      // `packagingId`, the column's name. A key Drizzle does not know is dropped without an
      // error, so the old `packaging` key answered 200 and changed nothing.
      ...(data.packagingId === undefined ? {} : { packagingId: data.packagingId }),
      ...(data.receivedQty === undefined ? {} : { receivedQty: data.receivedQty }),
      ...(data.acceptedQty === undefined ? {} : { acceptedQty: data.acceptedQty }),
      ...(data.rejectedQty === undefined ? {} : { rejectedQty: data.rejectedQty }),
      ...(data.shelfLifeApplicable === undefined
        ? {}
        : { shelfLifeApplicable: Boolean(data.shelfLifeApplicable) }),
      ...(data.shelfLifeDuration === undefined
        ? {}
        : { shelfLifeDuration: data.shelfLifeDuration }),
      ...(data.shelfLifeUnit === undefined ? {} : { shelfLifeUnit: data.shelfLifeUnit }),
      ...(data.manufacturingDate === undefined
        ? {}
        : {
            manufacturingDate: data.manufacturingDate
              ? new Date(data.manufacturingDate)
              : null,
          }),
      ...(data.expiryDate === undefined
        ? {}
        : { expiryDate: data.expiryDate ? new Date(data.expiryDate) : null }),
    });
    if (!updated) throw await notDraftError(orgId, grnId, 'edited');

    // A changed count can finish a receipt line or reopen one, so the receipt's status follows it,
    // the same way it does when a carton is added.
    if (data.receivedQty !== undefined) {
      await inwardRepo.refreshReceivingStatus(orgId, document.inwardId);
    }

    return lineOf(orgId, grnId, lineId);
  };

  /** Add a carton to a draft. */
  const addLine = async (
    orgId: string,
    grnId: string,
    data: AddGrnLineInput,
    membershipId: string,
  ): Promise<GrnLine> => {
    const result = await repo.addLine(orgId, grnId, {
      inwardLineId: data.inwardLineId,
      lotNumber: data.lotNumber ?? null,
      manufacturerLotCode: data.manufacturerLotCode ?? null,
      dateCode: data.dateCode ?? null,
      manufacturerVerified: data.manufacturerVerified,
      physicalConditionVerified: data.physicalConditionVerified,
      lotInformationVerified: data.lotInformationVerified,
      packagingId: data.packagingId ?? null,
      receivedQty: data.receivedQty,
      acceptedQty: data.acceptedQty,
      rejectedQty: data.rejectedQty,
      shelfLifeApplicable: data.shelfLifeApplicable ?? false,
      shelfLifeDuration: data.shelfLifeDuration ?? null,
      shelfLifeUnit: data.shelfLifeUnit ?? null,
      manufacturingDate: data.manufacturingDate ? new Date(data.manufacturingDate) : null,
      expiryDate: data.expiryDate ? new Date(data.expiryDate) : null,
      createdByMembershipId: membershipId,
    });

    if (!result) throw await notDraftError(orgId, grnId, 'added to');
    if ('reason' in result) {
      // Each refusal is about the SAME field but calls for a different correction, so they stay
      // separate: "already counted", "belongs to another line's document", and "not on this
      // receipt" are three different mistakes.
      if (result.reason === 'lines_already_received') throw refusalError(result);
      if (result.reason === 'line_not_on_grn') {
        throw createError(
          409,
          'This GRN documents a different receipt line. A GRN covers one line, so cut a separate document for this one.',
          { code: 'GRN_LINE_MISMATCH' },
        );
      }
      throw createError(400, "That line is not on this GRN's inward", {
        code: 'GRN_LINE_NOT_ON_INWARD',
      });
    }

    const document = await repo.findById(orgId, grnId);
    if (document) await inwardRepo.refreshReceivingStatus(orgId, document.inwardId);

    return lineOf(orgId, grnId, result.id);
  };

  /** Remove a carton from a draft. */
  const removeLine = async (
    orgId: string,
    grnId: string,
    lineId: string,
  ): Promise<void> => {
    const result = await repo.deleteLine(orgId, grnId, lineId);
    if (!result) throw await notDraftError(orgId, grnId, 'edited');

    // Removing a carton can leave its receipt line short again.
    const document = await repo.findById(orgId, grnId);
    if (document) await inwardRepo.refreshReceivingStatus(orgId, document.inwardId);
  };

  /**
   * Void a document, reversing whatever stock it posted.
   *
   * THE REVERSAL IS READ FROM THE LEDGER, not reconstructed. What this replaced rebuilt the
   * credit by casting `details->>'quantity'` out of `inventory_item_events` — a replay over a
   * narrative log that did not recognise a manual stock edit, so a corrected balance was reversed
   * with a number that had never been the delta.
   *
   * It REFUSES rather than going negative: if any of the material has already been issued, the
   * reversing leg takes its position below zero and the posting path throws, rolling the whole
   * cancellation back. A GRN whose goods are half-consumed cannot be un-received, and reversing
   * only what is left would leave a balance describing material nobody can find.
   *
   * The GRN's IQC tasks go with it. A task nobody has started is removed, so the cancelled
   * cartons do not sit in the inspection queue; once any inspection has started the cancel is
   * refused, because the lot has a quality record (and possibly stock moved by it) that a
   * cancellation must not erase — that lot is corrected through an NCR or an adjustment instead.
   *
   * The receipt's lines and status are re-derived afterwards, so a cancelled line reads as not
   * received and can be counted again on a new GRN.
   */
  const cancel = async (
    orgId: string,
    id: string,
    data: CancelGrnInput,
    membershipId: string,
  ): Promise<Grn> => {
    const reason = data.reason;
    const cancelled = await db.transaction(async (tx) => {
      const result = await createGrnRepository(tx).cancel(orgId, id, reason, tx);
      if (!result) return undefined;

      const iqcRepo = createIqcRepository(tx);
      const { rows: tasks } = await iqcRepo.listTasks(orgId, {
        grnId: id,
        limit: 500,
        offset: 0,
      });
      const inspected = tasks.filter((task) => task.status !== 'awaiting_iqc');
      if (inspected.length > 0) {
        throw createError(
          409,
          `${result.grn.grnNumber} is already being inspected (${inspected
            .map((task) => `${task.taskNumber}: ${task.status}`)
            .join(
              ', ',
            )}), so it cannot be cancelled. Correct the lot through an NCR or a stock adjustment.`,
          {
            code: 'GRN_ALREADY_INSPECTED',
            details: { taskNumbers: inspected.map((task) => task.taskNumber) },
          },
        );
      }
      const stockRepo = createStockRepository(tx);
      for (const task of tasks) {
        await stockRepo.detachLotsFromTask(orgId, task.id);
        await iqcRepo.deleteTask(orgId, task.id);
        await iqcRepo.insertAuditLog(orgId, {
          eventType: 'task_cancelled',
          entityType: 'task',
          entityId: task.taskNumber,
          createdByMembershipId: membershipId,
          details: { grnId: id, grnNumber: result.grn.grnNumber, reason },
          note: `Removed ${task.taskNumber}: ${result.grn.grnNumber} was cancelled (${reason})`,
        });
      }

      const stock = createStockService({ repo: createStockRepository(tx), db: tx });
      await stock.reverseForSources({
        orgId,
        sourceKind: 'grn_line',
        sourceIds: result.lineIds,
        reason: 'grn_cancel_reversal',
        note: `Cancelled ${result.grn.grnNumber}`,
        membershipId,
        // One reversal per GRN, so a retried cancellation cannot double-reverse.
        idempotencyKey: `grn-cancel:${result.grn.id}`,
      });
      if (tasks.length > 0) {
        log?.info(
          { orgId, grnId: id, tasksRemoved: tasks.map((task) => task.taskNumber) },
          'removed unstarted iqc tasks of cancelled grn',
        );
      }
      return result.grn;
    });
    if (cancelled) {
      await inwardRepo.refreshReceivingStatus(orgId, cancelled.inwardId);
      return get(orgId, id);
    }

    const existing = await repo.findById(orgId, id);
    if (!existing) throw createError(404, 'GRN not found', { code: 'GRN_NOT_FOUND' });
    throw createError(409, 'This GRN is already cancelled', {
      code: 'GRN_ALREADY_CANCELLED',
    });
  };

  /** One carton, read back through the join so it carries the part identity. */
  const lineOf = async (
    orgId: string,
    grnId: string,
    lineId: string,
  ): Promise<GrnLine> => {
    const line = (await repo.findLines(orgId, grnId)).find((row) => row.id === lineId);
    if (!line)
      throw createError(404, 'GRN line not found', { code: 'GRN_LINE_NOT_FOUND' });
    return toGrnLine(line);
  };

  /** Separate "no such document" from "not a draft", which a conditional write cannot. */
  const notDraftError = async (orgId: string, grnId: string, verb: string) => {
    const existing = await repo.findById(orgId, grnId);
    if (!existing) return createError(404, 'GRN not found', { code: 'GRN_NOT_FOUND' });
    return createError(
      409,
      `This GRN is ${existing.status}; only a draft can be ${verb}`,
      {
        code: 'GRN_NOT_DRAFT',
      },
    );
  };

  /**
   * Receiving labels as a PDF, rendered on the server and kept in S3: one sticker-sized page per
   * carton, for one carton or every carton of its part. Rendered again only when what the labels
   * say (or the sticker size) changes.
   *
   * NOT frozen once issued, unlike a report: a part filed at IQC after the GRN was issued gains
   * its IPN, which the next print should carry. A cancelled GRN's labels are refused, as on
   * screen: they would identify goods that were never received.
   *
   * Every label PDF is also filed in `documents`, like the PO and PI: one row per stored file
   * (each scope and sticker size is its own file), updated in place on a re-render. Not shared
   * to a project, because a GRN and its receipt carry none.
   */
  const getLabels = async (
    orgId: string,
    id: string,
    query: GrnLabelsQuery,
    membershipId: string,
  ): Promise<FiledReportDownload> => {
    const grn = await get(orgId, id);
    if (grn.status === 'cancelled') {
      throw createError(
        409,
        'This GRN was cancelled, so its labels are no longer valid',
        {
          code: 'GRN_CANCELLED',
        },
      );
    }
    const line = grn.lines.find((item) => item.id === query.lineId);
    if (!line)
      throw createError(404, 'GRN line not found', { code: 'GRN_LINE_NOT_FOUND' });

    const lines =
      query.scope === 'part'
        ? grn.lines.filter((item) => item.inwardLineId === line.inwardLineId)
        : [line];
    const [inwardRow, inwardLines] = await Promise.all([
      inwardRepo.findById(orgId, grn.inwardId),
      inwardRepo.findLines(orgId, grn.inwardId),
    ]);
    const inward = { arrivedAt: inwardRow?.arrivedAt ?? null, lines: inwardLines };

    const labels = lines.map((item) => grnLabelFieldsOf(grn, item, inward));
    // To the hundredth of an inch, finer than any label printer feeds: each size is its own
    // stored file and documents row, and 3 and 3.0001 are the same sticker.
    const widthIn = Math.round(query.widthIn * 100) / 100;
    const heightIn = Math.round(query.heightIn * 100) / 100;
    const layout = grnLabelLayoutFor(widthIn, heightIn);
    const size = `${widthIn}x${heightIn}in`;
    const part = (line.mpn || `line-${line.lineNo}`).replace(/[^\w.-]+/g, '-');
    const filename =
      query.scope === 'part'
        ? `${grn.grnNumber}-${part}-labels.pdf`
        : `${grn.grnNumber}-carton-${line.lineNo}-label.pdf`;
    const which =
      query.scope === 'part' ? `part-${line.inwardLineId}` : `line-${line.id}`;

    return ensureFiledPdf(
      { db, documentKinds },
      {
        // Receiving is mounted on the customer tree only.
        owner: { orgId, portalType: 'customer', membershipId },
        kindCode: GENERATED_DOCUMENT_KIND_CODES.receivingLabel,
        share: null,
        key: `grn-labels/${orgId}/${grn.id}/${which}-${size}.pdf`,
        model: { labels, layout, size },
        templateVersion: GRN_LABEL_TEMPLATE_VERSION,
        frozen: false,
        filename,
        renderHtml: () =>
          renderGrnLabelsHtml({
            labels,
            layout,
            widthIn,
            heightIn,
            documentTitle: filename.replace(/\.pdf$/, ''),
          }),
        log,
        logContext: { orgId, grnId: id, scope: query.scope, labels: labels.length, size },
      },
    );
  };

  return {
    create,
    get,
    getLabels,
    list,
    issue,
    issueHeldDrafts,
    updateLine,
    addLine,
    removeLine,
    cancel,
  };
};

export type GrnService = ReturnType<typeof createGrnService>;
