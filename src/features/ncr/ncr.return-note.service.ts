import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import {
  toEligibleReturnNcr,
  toVendorReturnNote,
  toVendorReturnNoteSummary,
} from './ncr.return-note.dto.js';
import {
  createVendorReturnNoteRepository,
  type NcrLineRow,
  type VendorReturnNoteRepository,
} from './ncr.return-note.repository.js';
import type {
  CreateVendorReturnNoteInput,
  EligibleReturnNcrListResponse,
  ListEligibleNcrsQuery,
  ListVendorReturnNotesQuery,
  VendorReturnNoteListResponse,
  VendorReturnNoteResponse,
} from './ncr.return-note.schema.js';

/**
 * Vendor return notes: the paper that goes in the carton when rejected material is sent back.
 *
 * Deliberately NOT a workflow. The note has no status, asks nobody to approve it and moves no
 * stock — the NCR's return-to-vendor disposition already decided the material goes back, and
 * closing that NCR is what posts it out of `rejected`. The note only records, printably, which
 * reports' material is in the box and whether the vendor is asked to replace it.
 */
export const createVendorReturnNoteService = ({
  repo,
  db,
  log,
}: {
  repo: VendorReturnNoteRepository;
  db: DbClient;
  log?: Logger;
}) => {
  /**
   * Every rule a set of reports must pass to go out on one note, checked against what the
   * reports ARE rather than what the request says about them.
   *
   * The order is the order a person would fix things in: a report that does not exist, then one
   * that is not a return, then one already sent, and only then whether the rest belong together.
   * "Not a return" also covers a report still open: a disposition is only ever written in the
   * same step that approves it, so an open report has none.
   */
  const assertReturnableTogether = (requested: string[], rows: NcrLineRow[]): void => {
    const found = new Set(rows.map((row) => row.ncrId));
    const missing = requested.filter((id) => !found.has(id));
    if (missing.length > 0) {
      throw createError(404, 'One or more NCRs were not found', {
        code: 'NCR_NOT_FOUND',
        details: { ncrIds: missing },
      });
    }

    const notReturns = rows.filter((row) => row.disposition !== 'return_to_vendor');
    if (notReturns.length > 0) {
      throw createError(
        422,
        `Only NCRs dispositioned "return to vendor" can go on a return note: ${notReturns
          .map((row) => row.ncrNumber)
          .join(', ')}`,
        { code: 'NCR_NOT_RETURN_TO_VENDOR' },
      );
    }

    const alreadySent = rows.filter((row) => row.vendorReturnNoteId);
    if (alreadySent.length > 0) {
      throw createError(
        409,
        `Already on a return note: ${alreadySent.map((row) => row.ncrNumber).join(', ')}`,
        { code: 'NCR_ALREADY_ON_RETURN_NOTE' },
      );
    }

    // A note lists what is physically in the carton. A report whose inspection logged a defect
    // but condemned no units sends nothing back.
    const empty = rows.filter((row) => row.quantity <= 0);
    if (empty.length > 0) {
      throw createError(
        422,
        `No units were rejected on ${empty.map((row) => row.ncrNumber).join(', ')}, so there is nothing to send back`,
        { code: 'NOTHING_TO_RETURN' },
      );
    }

    // One note covers one inward: the carton goes back against the receipt it arrived on. One
    // inward also means one vendor and one project, which the note's header is taken from.
    if (new Set(rows.map((row) => row.inwardId)).size > 1) {
      throw createError(422, 'Every NCR on one note must be from the same inward', {
        code: 'INWARD_MISMATCH',
      });
    }
  };

  const listEligibleNcrs = async (
    orgId: string,
    query: ListEligibleNcrsQuery,
  ): Promise<EligibleReturnNcrListResponse> => {
    const { ncrId, ...filters } = query;
    let inwardId: string | undefined;
    if (ncrId) {
      // Scoped to one report's inward. An unknown id finds nothing, rather than every inward.
      const [anchor] = await repo.findNcrLines(orgId, [ncrId]);
      if (!anchor) return { items: [], total: 0 };
      inwardId = anchor.inwardId;
    }
    const { items, total } = await repo.listEligibleNcrs(orgId, { ...filters, inwardId });
    return { items: items.map(toEligibleReturnNcr), total };
  };

  const listNotes = async (
    orgId: string,
    query: ListVendorReturnNotesQuery,
  ): Promise<VendorReturnNoteListResponse> => {
    const { items, total } = await repo.listNotes(orgId, query);
    return { items: items.map(toVendorReturnNoteSummary), total };
  };

  const getNote = async (
    orgId: string,
    noteId: string,
  ): Promise<VendorReturnNoteResponse> => {
    const [note, lines] = await Promise.all([
      repo.findNote(orgId, noteId),
      repo.findLinesForNote(orgId, noteId),
    ]);
    if (!note) {
      throw createError(404, 'Return note not found', {
        code: 'VENDOR_RETURN_NOTE_NOT_FOUND',
      });
    }
    return toVendorReturnNote(note, lines);
  };

  const createNote = async (
    orgId: string,
    input: CreateVendorReturnNoteInput,
    actor: { membershipId: string; userName: string },
  ): Promise<VendorReturnNoteResponse> => {
    const rows = await repo.findNcrLines(orgId, input.ncrIds);
    assertReturnableTogether(input.ncrIds, rows);
    const first = rows[0]!;

    const noteId = await db.transaction(async (tx) => {
      const txRepo = createVendorReturnNoteRepository(tx);
      const noteNumber = await txRepo.allocateNoteNumber(orgId);
      // Every report is from one inward (checked above), so its addresses are the note's.
      const address = await txRepo.resolveAddresses(orgId, first.inwardId);
      const note = await txRepo.insertNote({
        orgId,
        noteNumber,
        noteType: input.noteType,
        vendorOrgId: first.vendorOrgId,
        vendorName: first.vendorName,
        projectId: first.projectId,
        remarks: input.remarks?.trim() || null,
        vendorAddressSnapshot: address.vendor,
        senderAddressSnapshot: address.sender,
        createdByMembershipId: actor.membershipId,
        createdByName: actor.userName,
      });

      // The checks above ran outside the transaction; this conditional write is the one that
      // holds under concurrency. Fewer rows than asked means another note took a report first.
      const attached = await txRepo.attachNcrs(orgId, note.id, input.ncrIds);
      if (attached.length !== input.ncrIds.length) {
        log?.warn(
          { orgId, requested: input.ncrIds.length, attached: attached.length },
          'return note lost a race for its ncrs; rolled back',
        );
        throw createError(
          409,
          'One or more NCRs were put on another return note just now',
          {
            code: 'NCR_ALREADY_ON_RETURN_NOTE',
          },
        );
      }
      return note.id;
    });

    return getNote(orgId, noteId);
  };

  return { listEligibleNcrs, listNotes, getNote, createNote };
};

export type VendorReturnNoteService = ReturnType<typeof createVendorReturnNoteService>;
