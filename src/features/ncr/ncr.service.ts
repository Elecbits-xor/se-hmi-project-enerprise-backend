import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import type { NewNcrRow } from '../../db/schema/ncr.js';
import type {
  QualityState,
  StockTransactionKind,
} from '../../shared/constants/constants.js';
import type { FiledReportDownload } from '../../shared/pdf/report.schema.js';
import type { DocumentKindRepository } from '../document-kind/document-kind.repository.js';
import { GENERATED_DOCUMENT_KIND_CODES } from '../document-kind/document-kind.code.js';
import { ensureFiledPdf } from '../documents/documents.generated.js';
import { createStockRepository } from '../stock/stock.repository.js';
import { createStockService } from '../stock/stock.service.js';
import { createIqcRepository } from '../iqc/iqc.repository.js';
import { createIqcService } from '../iqc/iqc.service.js';
import { toEligibleIqcTaskDto, toNcrDto, toNcrMaterialOutcome } from './ncr.dto.js';
import { createNcrRepository } from './ncr.repository.js';
import {
  buildNcrReport,
  NCR_REPORT_TEMPLATE_VERSION,
  ncrReportFilename,
} from './ncr.report.js';
import { renderNcrReportHtml } from './ncr.report.html.js';
import type { IqcTaskForNcr, NcrRepository } from './ncr.repository.js';
import type {
  ApproveDispositionInput,
  CreateNcrInput,
  EligibleIqcTaskListResponse,
  ListEligibleIqcTasksQuery,
  ListNcrsQuery,
  NcrListResponse,
  NcrResponse,
  NcrSummaryResponse,
  NcrSeverity,
  NcrDisposition,
  UpdateNcrInput,
} from './ncr.schema.js';

/**
 * What the inspection itself says the report should read, before anyone edits it.
 *
 * Pure so the picker can show the same text the create call would write: the dropdown previews a
 * draft, and submitting without touching it produces exactly that draft rather than something the
 * server recomputed differently.
 */
export const draftNcrFromTask = (
  task: IqcTaskForNcr,
): { severity: NcrSeverity; description: string } => {
  const defects = Array.isArray(task.defectSummary)
    ? (task.defectSummary as Record<string, unknown>[])
    : [];
  const parameters = Array.isArray(task.parameterResults)
    ? (task.parameterResults as Record<string, unknown>[])
    : [];

  let description = '';

  if (defects.length > 0) {
    description = defects
      .map((d) => {
        // `reason` / `failureReasonCode` are the retired defect-catalog shape. Inspections filed
        // before the catalog was removed still hold it in their jsonb, and an NCR raised off one
        // of those must still read as something, so the label falls back through both.
        const label = d.name || d.reason || d.failureReasonCode || 'Failed check';
        return `${String(label)}: ${String(d.notes || 'Defect observed')} (${String(d.affectedUnits || 1)} units affected)`;
      })
      .join('\n');
  } else {
    const failedParams = parameters.filter((p) => p.status === 'fail');
    if (failedParams.length > 0) {
      description = failedParams
        .map(
          (p) =>
            `Parameter "${String(p.name)}" failed: ${p.measuredValue ? `Measured ${String(p.measuredValue)}` : String(p.notes || 'Out of spec')}`,
        )
        .join('\n');
    }
  }

  if (!description.trim()) {
    description = `Non-conformance identified during incoming quality inspection on task ${task.taskNumber}.`;
  }

  // A critical or major defect class is what separates a report that holds the lot from one that
  // merely records it, so it drives severity rather than the failed-unit count. The class is the
  // failed checklist item's own, copied onto the defect when the inspection was filed.
  const hasMajorOrCritical = defects.some(
    (d) => d.severityClass === 'critical' || d.severityClass === 'major',
  );

  return { severity: hasMajorOrCritical ? 'major' : 'minor', description };
};

/** Did anything actually fail here? Mirrors the picker's SQL predicate. */
const hasFailures = (task: IqcTaskForNcr): boolean => {
  const defects = Array.isArray(task.defectSummary) ? task.defectSummary : [];
  return task.failedQty > 0 || task.status === 'rejected' || defects.length > 0;
};

/**
 * Non-Conformance Report (NCR) business logic service.
 *
 * Implements the quality non-conformance lifecycle:
 *   - Auto-prefilling technical defect observations and metadata from IQC inspection tasks
 *   - Enforcing single active NCR per IQC task
 *   - Guarding mandatory disposition approval prior to closure
 *   - Ensuring immutability on closed NCR records
 */
/**
 * WHAT EACH DISPOSITION DOES TO THE MATERIAL.
 *
 * The rejected stock an inspection left behind sits in `rejected`, visible and countable,
 * waiting for exactly this decision. Each disposition is one posting out of that state:
 *
 *   use_as_is         -> available   a concession; the goods are used despite the deviation
 *   scrap             -> scrapped    terminal, kept for history and never issuable again
 *   return_to_vendor  -> (gone)      they leave the building, so the posting is one negative leg
 *   rework            -> on_hold     held while the defect is worked on, then re-inspected
 *   sorting           -> available   only the quantity found good; the rest stays `rejected`
 *
 * The state a disposition lands in, or null where the material leaves us entirely.
 */
const DISPOSITION_OUTCOME: Record<
  NcrDisposition,
  {
    reason: StockTransactionKind;
    to: QualityState | null;
    /*
     * The bin the material MOVES to, where the decision puts it somewhere else physically.
     * Scrap is the only one: condemned stock has to leave the hold rack, or it sits beside
     * material still awaiting a decision and the two get picked from the same shelf. The rest
     * change state where they stand — a concession does not move a box.
     */
    toBin?: 'scrap';
  }
> = {
  use_as_is: { reason: 'use_as_is', to: 'available' },
  scrap: { reason: 'scrap', to: 'scrapped', toBin: 'scrap' },
  return_to_vendor: { reason: 'return_to_vendor', to: null },
  rework: { reason: 'rework', to: 'on_hold' },
  sorting: { reason: 'sorting', to: 'available' },
};

// Inspection states with no submitted failed count yet, so nothing an NCR could dispose of.
const INSPECTION_NOT_SUBMITTED = new Set([
  'awaiting_iqc',
  'in_progress',
  'reinspection_requested',
]);

export const createNcrService = ({
  repo,
  db,
  documentKinds,
  log,
}: {
  repo: NcrRepository;
  db: DbClient;
  // Resolves the kind the generated report is filed under, beside the org's other documents.
  documentKinds: DocumentKindRepository;
  log?: Logger;
}) => {
  const getDefaultDueDate = (): string => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return d.toISOString().split('T')[0]!;
  };

  /**
   * Resolves the inspection an NCR is being raised from, refusing anything that is not a genuine,
   * un-reported failure. Both entry points funnel through here so the rule cannot be true on one
   * route and false on the other.
   */
  const resolveFailedTask = async (
    orgId: string,
    iqcTaskId: string,
  ): Promise<IqcTaskForNcr> => {
    const task = await repo.findIqcTaskForPrefill(orgId, iqcTaskId);
    if (!task) {
      throw createError(404, 'IQC inspection not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    if (!hasFailures(task)) {
      throw createError(
        422,
        `IQC inspection ${task.taskNumber} recorded no failures, so there is nothing to report`,
        { code: 'IQC_TASK_NOT_FAILED' },
      );
    }

    const existingOpen = await repo.findOpenNcrByIqcTaskId(orgId, iqcTaskId);
    if (existingOpen) {
      throw createError(
        409,
        `An active NCR (${existingOpen.ncrNumber}) already exists for this IQC inspection`,
        {
          code: 'NCR_ALREADY_EXISTS',
          ncrId: existingOpen.id,
          ncrNumber: existingOpen.ncrNumber,
        },
      );
    }

    return task;
  };

  /**
   * Raise an NCR against a failed inspection.
   *
   * Part, vendor and material kind are read off the inspection and never off the request: a report
   * that named a different lot than the one that failed would be untraceable back to the material
   * it holds. Severity and deficiency accept an override, defaulting to what the inspection implies.
   */
  // `_membershipId` names who acted; only the notification wrapper reads it (by position).
  const createNcr = async (
    orgId: string,
    input: CreateNcrInput,
    userName: string,
    _membershipId?: string,
  ): Promise<NcrResponse> => {
    const task = await resolveFailedTask(orgId, input.iqcTaskId);
    const draft = draftNcrFromTask(task);

    const ncrNumber = await repo.allocateNcrNumber(orgId);

    const row = await repo.createNcr({
      orgId,
      ncrNumber,
      revisionNumber: 0,
      materialKind: task.materialKind,
      mpn: task.mpn ?? null,
      vendorName: task.vendorName ?? null,
      iqcTaskId: task.id,
      affectedQty: task.failedQty,
      projectId: task.projectId,
      severity: input.severity ?? draft.severity,
      description: input.description?.trim() || draft.description,
      dueDate: input.dueDate ?? getDefaultDueDate(),
      status: 'open',
      issuedByName: userName,
    });

    // Read back so the response carries the project's name and kind, not just its id.
    const created = await repo.findNcrById(orgId, row.id);
    return toNcrDto(created!);
  };

  /** The one-click path from the IQC bench: same rules, no body, nothing to override. */
  const createNcrFromIqc = async (
    orgId: string,
    iqcTaskId: string,
    userName: string,
    membershipId?: string,
  ): Promise<NcrResponse> => createNcr(orgId, { iqcTaskId }, userName, membershipId);

  const listEligibleIqcTasks = async (
    orgId: string,
    query: ListEligibleIqcTasksQuery,
  ): Promise<EligibleIqcTaskListResponse> => {
    const { items, total } = await repo.listEligibleIqcTasks(orgId, query);
    return {
      items: items.map((task) => toEligibleIqcTaskDto(task, draftNcrFromTask(task))),
      total,
    };
  };

  const getNcr = async (orgId: string, id: string): Promise<NcrResponse> => {
    const row = await repo.findNcrById(orgId, id);
    if (!row) {
      throw createError(404, 'NCR not found', { code: 'NCR_NOT_FOUND' });
    }
    // The single-NCR read carries the material outcome; the list does not, because a list of
    // fifty would be fifty ledger reads for a column nobody renders there.
    const posting = await repo.findDispositionPosting(orgId, id);
    return toNcrDto({ ...row, materialOutcome: toNcrMaterialOutcome(posting) });
  };

  const listNcrs = async (
    orgId: string,
    query: ListNcrsQuery,
  ): Promise<NcrListResponse> => {
    const { items, total } = await repo.listNcrs(orgId, query);
    return { items: items.map(toNcrDto), total };
  };

  const getNcrSummary = async (orgId: string): Promise<NcrSummaryResponse> => {
    return repo.getNcrSummary(orgId);
  };

  const updateNcr = async (
    orgId: string,
    id: string,
    input: UpdateNcrInput,
  ): Promise<NcrResponse> => {
    const existing = await repo.findNcrById(orgId, id);
    if (!existing) {
      throw createError(404, 'NCR not found', { code: 'NCR_NOT_FOUND' });
    }

    if (existing.status === 'closed') {
      throw createError(409, 'Cannot modify an already closed NCR', {
        code: 'NCR_ALREADY_CLOSED',
      });
    }

    const patch: Partial<NewNcrRow> = {};
    if (input.severity !== undefined) patch.severity = input.severity;
    if (input.description !== undefined) patch.description = input.description;
    if (input.vendorName !== undefined) patch.vendorName = input.vendorName;
    if (input.mpn !== undefined) patch.mpn = input.mpn;
    if (input.dueDate !== undefined) patch.dueDate = input.dueDate;
    if (input.bumpRevision) {
      patch.revisionNumber = existing.revisionNumber + 1;
    }

    const updated = await repo.updateNcr(orgId, id, patch);
    return toNcrDto({ ...existing, ...updated! });
  };

  const approveDisposition = async (
    orgId: string,
    id: string,
    input: ApproveDispositionInput,
    userName: string,
    _membershipId?: string,
  ): Promise<NcrResponse> => {
    const existing = await repo.findNcrById(orgId, id);
    if (!existing) {
      throw createError(404, 'NCR not found', { code: 'NCR_NOT_FOUND' });
    }

    if (existing.status === 'closed') {
      throw createError(409, 'Cannot approve disposition on an already closed NCR', {
        code: 'NCR_ALREADY_CLOSED',
      });
    }

    const updated = await repo.updateNcr(orgId, id, {
      disposition: input.disposition,
      dispositionNotes: input.dispositionNotes ?? null,
      dispositionApprovedAt: new Date(),
      dispositionApprovedByName: userName,
      status: 'disposition_approved',
    });

    return toNcrDto({ ...existing, ...updated! });
  };

  const closeNcr = async (
    orgId: string,
    id: string,
    userName: string,
    membershipId: string,
    sortedGoodQty?: number,
    scrapBinId?: string,
    warehouseId?: string,
  ): Promise<NcrResponse> => {
    const existing = await repo.findNcrById(orgId, id);
    if (!existing) {
      throw createError(404, 'NCR not found', { code: 'NCR_NOT_FOUND' });
    }

    if (existing.status === 'closed') {
      throw createError(409, 'NCR is already closed', {
        code: 'NCR_ALREADY_CLOSED',
      });
    }

    if (!existing.disposition) {
      throw createError(
        422,
        'Cannot close NCR without an approved material disposition',
        { code: 'DISPOSITION_REQUIRED' },
      );
    }

    const disposition = existing.disposition as NcrDisposition;
    const outcome = DISPOSITION_OUTCOME[disposition];
    if (!outcome) {
      throw createError(422, `Unknown disposition "${existing.disposition}"`, {
        code: 'DISPOSITION_UNKNOWN',
      });
    }

    /*
     * THE MATERIAL MOVES HERE, NOT AT APPROVAL.
     *
     * Approving a disposition decides what SHOULD happen to the goods; closing says the physical
     * work is done. Posting at approval would state in the ledger that material had been scrapped
     * or shipped back while it was still sitting on the quality-hold rack, which is precisely the
     * kind of claim a ledger exists to make impossible.
     *
     * The close and the posting share one transaction: an NCR that reads closed while its stock
     * never moved is the same lie in the other direction.
     */
    const updated = await db.transaction(async (tx) => {
      const txRepo = createNcrRepository(tx);
      const stock = createStockService({ repo: createStockRepository(tx), db: tx });

      /*
       * Only what this very inspection rejected. An NCR has no quantity column of its own — the
       * rejected positions ARE the quantity, which is why IQC leaves them visible instead of
       * subtracting them away.
       */
      const rejected = existing.iqcTaskId
        ? (
            await stock.listPositions(orgId, {
              iqcTaskId: existing.iqcTaskId,
              qualityState: 'rejected',
            })
          ).positions.filter((position) => position.quantity > 0)
        : [];

      /*
       * CLOSED BEFORE THE VERDICT, THE FAILED UNITS ARE STILL IN QUARANTINE.
       *
       * The NCR is meant to be closed before the inspection is approved, so its decision is what
       * happens to the failed units rather than a correction applied after they were parked in
       * `rejected`. They are taken straight out of quarantine here, and the approval then moves
       * only what is left. Before the inspection is submitted there is no failed count to act
       * on, so closing then is refused rather than posting nothing.
       */
      const task =
        rejected.length === 0 && existing.iqcTaskId
          ? await txRepo.findIqcTaskForPrefill(orgId, existing.iqcTaskId)
          : null;
      if (task && INSPECTION_NOT_SUBMITTED.has(task.status)) {
        throw createError(
          409,
          `Submit the inspection on ${task.taskNumber} before closing this NCR`,
          { code: 'INSPECTION_NOT_SUBMITTED' },
        );
      }
      const isAwaitingVerdict = task?.status === 'pending_approval' && task.failedQty > 0;
      const listQuarantined = async (taskId: string) =>
        (
          await stock.listPositions(orgId, {
            iqcTaskId: taskId,
            qualityState: 'quarantine',
          })
        ).positions.filter((position) => position.quantity > 0);
      let quarantined = task && isAwaitingVerdict ? await listQuarantined(task.id) : [];

      /*
       * A GRN on a receipt with no warehouse books nothing, so there is no stock yet for the
       * decision to act on. It is booked here, into the warehouse the closer names (saved on the
       * receipt, as approval would), rather than closing the report with nothing moved.
       */
      if (task && isAwaitingVerdict && quarantined.length === 0) {
        await createIqcService({
          repo: createIqcRepository(tx),
          db: tx,
          log,
        }).bookReceiptForTask(orgId, task.id, membershipId, warehouseId);
        quarantined = await listQuarantined(task.id);
      }

      const source =
        rejected.length > 0
          ? {
              qualityState: 'rejected' as const,
              positions: rejected,
              total: rejected.reduce((sum, position) => sum + position.quantity, 0),
            }
          : quarantined.length > 0 && task
            ? {
                qualityState: 'quarantine' as const,
                positions: quarantined,
                total: Math.min(
                  task.failedQty,
                  quarantined.reduce((sum, position) => sum + position.quantity, 0),
                ),
              }
            : null;

      if (source) {
        const available = source.total;

        /*
         * Sorting is the one disposition whose outcome is two piles. The caller says how many
         * were found good; the remainder keeps its `rejected` state and waits for its own
         * disposition, which is the whole reason a sort was ordered.
         */
        if (disposition === 'sorting' && sortedGoodQty === undefined) {
          throw createError(422, 'Say how many units the sort found good', {
            code: 'SORTED_QTY_REQUIRED',
          });
        }
        const moving = disposition === 'sorting' ? sortedGoodQty! : available;
        if (moving > available) {
          throw createError(
            422,
            `Only ${available} units failed against this NCR; cannot release ${moving}`,
            { code: 'SORTED_QTY_TOO_HIGH' },
          );
        }

        /*
         * Resolved once for the whole posting: every leg of one transaction goes to the same
         * place. `resolveSystemBin` refuses rather than inventing a bin, and that refusal must
         * not block a disposition somebody has already carried out on the floor — a warehouse
         * without the bin keeps the state change where the stock stands.
         */
        let destinationBin: string | null = null;
        if (outcome.toBin) {
          const choices = await stock.listBinsForPurpose(
            orgId,
            source.positions[0].warehouseId,
            outcome.toBin,
          );
          /*
           * Only one bin needs no decision. Several DO — falling back to the system default
           * there would file condemned stock in a place nobody nominated, which is the quiet
           * assumption this refusal exists to prevent.
           */
          const chosen = scrapBinId
            ? choices.find((bin) => bin.id === scrapBinId)
            : choices.length === 1
              ? choices[0]
              : undefined;

          if (scrapBinId && !chosen) {
            throw createError(
              422,
              'That bin is not a scrap location in the warehouse holding this material',
              { code: 'SCRAP_BIN_INVALID' },
            );
          }
          /*
           * ASK, DO NOT GUESS, WHEN THERE IS A CHOICE.
           *
           * A site with one scrap cage has nothing to decide. A site with a cage per line does,
           * and picking the default for them would put condemned stock in a place nobody
           * nominated — which is exactly the kind of quiet assumption a scrap record must not
           * contain. The options travel with the refusal so the caller can offer them.
           */
          if (!chosen && choices.length > 1) {
            throw createError(422, 'Choose which scrap location this material goes to', {
              code: 'SCRAP_BIN_REQUIRED',
              details: {
                bins: choices.map((bin) => ({
                  id: bin.id,
                  binCode: bin.binCode,
                  name: bin.name,
                })),
              },
            });
          }
          // No scrap bin at all is a provisioning gap, and must not block a disposition that
          // has already happened on the floor: the state change stands where the stock is.
          destinationBin = chosen?.id ?? null;
        }

        /*
         * Taken from the positions in order until the quantity is met, so a lot split across
         * two bins is drawn down bin by bin rather than posted against whichever row happened
         * to come back first. From `rejected` only the decided quantity moves and a sort's
         * remainder stays where it is; from quarantine every failed unit leaves, and a sort's
         * remainder goes to the hold rack as `rejected` to wait for its own decision.
         */
        const legs: Array<{
          materialId: string;
          binId: string;
          lotId: string | null;
          qualityState: QualityState;
          quantity: number;
        }> = [];
        /*
         * Released units join the inspection's passed ones, so the lot stays in one bin: on the
         * shelf it was put away to, or in receiving where put-away will collect both. Where
         * nothing has passed yet they stay where they stand.
         */
        const passedBinId =
          outcome.to === 'available' && existing.iqcTaskId
            ? ((
                await stock.listPositions(orgId, {
                  iqcTaskId: existing.iqcTaskId,
                  qualityState: 'available',
                })
              ).positions
                .filter((position) => position.quantity > 0)
                .sort((a, b) => b.quantity - a.quantity)[0]?.binId ?? null)
            : null;

        let toDraw = source.qualityState === 'rejected' ? moving : available;
        let toDecide = moving;
        for (const position of source.positions) {
          if (toDraw <= 0) break;
          const take = Math.min(position.quantity, toDraw);
          toDraw -= take;
          const decided = Math.min(take, toDecide);
          toDecide -= decided;
          legs.push({
            materialId: position.materialId,
            binId: position.binId,
            lotId: position.lotId,
            qualityState: source.qualityState,
            quantity: -take,
          });
          if (decided > 0 && outcome.to) {
            legs.push({
              materialId: position.materialId,
              binId: destinationBin ?? passedBinId ?? position.binId,
              lotId: position.lotId,
              qualityState: outcome.to,
              quantity: decided,
            });
          }
          if (take > decided) {
            const holdBinId = await stock
              .resolveSystemBin(orgId, position.warehouseId, 'quality_hold')
              .catch(() => position.binId);
            legs.push({
              materialId: position.materialId,
              binId: holdBinId,
              lotId: position.lotId,
              qualityState: 'rejected',
              quantity: take - decided,
            });
          }
        }

        if (legs.length > 0) {
          await stock.postTransaction({
            orgId,
            reason: outcome.reason,
            sourceKind: 'ncr',
            sourceId: existing.id,
            // Derived from the NCR, so a retried close finds the posting already made and adds
            // nothing rather than moving the same goods twice.
            idempotencyKey: `ncr-disposition:${existing.id}`,
            membershipId,
            // `use_as_is` requires one, and the approver's own words are the honest note: it is a
            // concession on non-conforming goods and the ledger should carry why.
            note:
              existing.dispositionNotes ?? `NCR ${existing.ncrNumber}: ${disposition}`,
            legs,
          });

          log?.info(
            { orgId, ncrId: existing.id, disposition, quantity: moving },
            'ncr disposition posted to stock',
          );
        }
      }

      const closed = await txRepo.updateNcr(orgId, id, {
        status: 'closed',
        closedAt: new Date(),
        closedByName: userName,
      });
      // Read back inside the same transaction, so the response states what was actually written
      // rather than what the caller asked for.
      const posting = await txRepo.findDispositionPosting(orgId, id);
      return { closed, outcome: toNcrMaterialOutcome(posting) };
    });

    return toNcrDto({
      ...existing,
      ...updated.closed!,
      materialOutcome: updated.outcome,
    });
  };

  /**
   * The NCR as a PDF, rendered on the server and kept in S3 — the PO/PI rule: rendered again only
   * when what the report says changes, and frozen once the NCR is closed, because a closed NCR's
   * report is the record. Built from the same read as the detail endpoint, so the PDF and the
   * screen cannot disagree.
   *
   * Filed in `documents` like the PO and PI, under the customer face (the only tree NCR is
   * mounted on), and in the project's file room when the NCR's project is the org's own. A
   * free-issue project belongs to the org that sent the material, so the report is not put there.
   */
  const getNcrReport = async (
    orgId: string,
    id: string,
    membershipId: string,
  ): Promise<FiledReportDownload> => {
    const ncr = await getNcr(orgId, id);
    const orgName = (await repo.findOrgName(orgId)) ?? '';
    const report = buildNcrReport(ncr, orgName);
    return ensureFiledPdf(
      { db, documentKinds },
      {
        owner: { orgId, portalType: 'customer', membershipId },
        kindCode: GENERATED_DOCUMENT_KIND_CODES.ncrReport,
        share: ncr.project?.isOwn
          ? { projectId: ncr.project.id, note: 'Generated from the NCR' }
          : null,
        key: `ncr-reports/${orgId}/${id}.pdf`,
        model: report,
        templateVersion: NCR_REPORT_TEMPLATE_VERSION,
        frozen: ncr.status === 'closed',
        filename: ncrReportFilename(ncr),
        renderHtml: () => renderNcrReportHtml(report, new Date()),
        log,
        logContext: { orgId, ncrId: id, document: 'ncr_report' },
      },
    );
  };

  return {
    createNcr,
    createNcrFromIqc,
    listEligibleIqcTasks,
    getNcr,
    getNcrReport,
    listNcrs,
    getNcrSummary,
    updateNcr,
    approveDisposition,
    closeNcr,
  };
};

export type NcrService = ReturnType<typeof createNcrService>;
