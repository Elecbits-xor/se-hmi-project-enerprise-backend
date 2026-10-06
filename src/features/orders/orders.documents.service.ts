import createError from 'http-errors';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import type { Logger } from 'pino';
import { presignGetUrl } from '../../shared/s3.js';
import { isShipmentEditable } from './orders.schema.js';
import type {
  AttachChallanDocumentInput,
  AttachShipmentDocumentInput,
  CancelChallanInput,
  IssueChallanInput,
  ShipmentDocument,
} from './orders.schema.js';
import type {
  ShipmentDocumentRepository,
  ShipmentDocumentRowWithFile,
} from './orders.documents.repository.js';

/**
 * A consignment's paperwork (docs/40).
 *
 * Two mechanisms behind one list. An e-way bill and a tax invoice can only be UPLOADED, because
 * each is numbered elsewhere — by the government portal and by the accounting system — and
 * generating either here would put a second source of truth under a legal number. The delivery
 * challan is ours to issue, so it is the only thing this service numbers.
 */
/** The partial unique index that allows one LIVE challan per consignment (migration 0164). */
const LIVE_CHALLAN_CONSTRAINT = 'uq_delivery_challans_live_shipment';

export const createShipmentDocumentService = (deps: {
  repo: ShipmentDocumentRepository;
  log?: Logger;
}) => {
  const { repo, log } = deps;

  /**
   * A stored key becomes a link only at the moment someone asks, never in the database: the
   * bucket is private and a presigned url expires, so one written down would be dead by the time
   * it was read.
   */
  const toDto = async (row: ShipmentDocumentRowWithFile): Promise<ShipmentDocument> => ({
    id: row.id,
    kind: row.kind,
    source: row.source,
    docNumber: row.docNumber,
    docDate: row.docDate,
    documentId: row.documentId,
    filename: row.filename,
    downloadUrl: row.fileKey ? await presignGetUrl(row.fileKey) : null,
    challan: row.challanId
      ? {
          id: row.challanId,
          purpose: row.challanPurpose!,
          notes: row.challanNotes,
          cancelledAt: row.challanCancelledAt?.toISOString() ?? null,
          cancelReason: row.challanCancelReason,
        }
      : null,
    createdAt: row.createdAt.toISOString(),
  });

  const listForShipment = async (shipmentId: string): Promise<ShipmentDocument[]> => {
    const rows = await repo.listForShipment(shipmentId);
    return Promise.all(rows.map(toDto));
  };

  /**
   * The consignment, proved to be this org's to sell.
   *
   * 404 rather than 403 for another org's: whether a consignment exists is itself information.
   */
  const requireSellerShipment = async (orgId: string, shipmentId: string) => {
    const shipment = await repo.findSellerShipment(orgId, shipmentId);
    if (!shipment) {
      throw createError(404, 'Consignment not found', { code: 'SHIPMENT_NOT_FOUND' });
    }
    return shipment;
  };

  const attachDocument = async (
    orgId: string,
    shipmentId: string,
    input: AttachShipmentDocumentInput,
    membershipId: string | null,
  ): Promise<ShipmentDocument[]> => {
    await requireSellerShipment(orgId, shipmentId);

    /*
     * The file must already be this org's. The composite FK would refuse another org's anyway,
     * but it would do so as a 500 — this says what is wrong.
     */
    const file = await repo.findOwnDocument(orgId, input.documentId);
    if (!file) {
      throw createError(404, 'File not found', { code: 'DOCUMENT_NOT_FOUND' });
    }

    /*
     * A challan WE issued is not replaceable by an upload. The two would both claim to be the
     * consignment's challan while carrying different numbers, and the one in the series is ours.
     * Cancel it first and the upload is then free to take the slot.
     */
    if (input.kind === 'delivery_challan') {
      const live = await repo.findLiveChallan(shipmentId);
      if (live) {
        throw createError(
          409,
          `This consignment already has challan ${live.challanNumber}. Cancel it before attaching a different one.`,
          { code: 'CHALLAN_ALREADY_ISSUED' },
        );
      }
    }

    await repo.attachDocument({
      orgId,
      shipmentId,
      kind: input.kind,
      documentId: input.documentId,
      docNumber: input.docNumber ?? null,
      docDate: input.docDate ?? null,
      membershipId,
    });
    log?.info({ shipmentId, kind: input.kind }, 'shipment document attached');

    return listForShipment(shipmentId);
  };

  const removeDocument = async (
    orgId: string,
    shipmentId: string,
    id: string,
  ): Promise<ShipmentDocument[]> => {
    await requireSellerShipment(orgId, shipmentId);

    /*
     * Decide BEFORE deleting. A generated challan's number is in a series an auditor reads end
     * to end, so its row is never removed — it is cancelled, which keeps the record of what
     * happened to that number.
     */
    const existing = await repo.findDocumentRow(orgId, shipmentId, id);
    if (!existing) {
      throw createError(404, 'Document not found on this consignment', {
        code: 'SHIPMENT_DOCUMENT_NOT_FOUND',
      });
    }
    if (existing.source === 'generated') {
      throw createError(409, 'Cancel the challan instead of removing it', {
        code: 'CHALLAN_NOT_REMOVABLE',
      });
    }

    await repo.removeDocument(orgId, shipmentId, id);
    log?.info({ shipmentId, id }, 'shipment document removed');
    return listForShipment(shipmentId);
  };

  /**
   * Issue the challan: allocate the number, freeze the date, record it.
   *
   * ONLY BEFORE DISPATCH. The challan is the paper the goods move on, so issuing one for a
   * consignment that has already left is describing a journey that happened without it.
   *
   * It is also what FREEZES the consignment — see `isChallanIssued` below, which the edit path
   * consults. The challan's content is read through the consignment at render time rather than
   * copied, so a consignment still free to change would move the ground under a document already
   * in someone's hand.
   */
  const issueChallan = async (
    orgId: string,
    shipmentId: string,
    input: IssueChallanInput,
    membershipId: string | null,
  ) => {
    const shipment = await requireSellerShipment(orgId, shipmentId);

    if (!isShipmentEditable(shipment.status)) {
      throw createError(
        409,
        `${shipment.shipmentNumber} is ${shipment.status}; a challan is issued before dispatch, not after`,
        { code: 'CHALLAN_TOO_LATE' },
      );
    }

    const live = await repo.findLiveChallan(shipmentId);
    if (live) {
      // Idempotent on purpose: a retried request must not burn a second number. The series is
      // read by an auditor, and a gap in it is a question nobody can answer afterwards.
      return live;
    }

    /*
     * The read above is a check-then-act, which a double submit races past: both callers see no
     * live challan and both insert. The partial unique index is what actually decides, so the
     * loser is caught here and handed the winner's challan — the behaviour the caller was
     * promised. Its transaction rolls back, so the number it drew is released rather than lost.
     */
    let challan;
    try {
      challan = await repo.issueChallan({
        orgId,
        shipmentId,
        purpose: input.purpose,
        notes: input.notes ?? null,
        membershipId,
      });
    } catch (error) {
      /*
       * Only ONE of the two unique constraints means a lost race.
       *
       * `uq_delivery_challans_live_shipment` is the other caller getting there first, and the
       * answer is its challan. A collision on `uq_delivery_challans_org_number` means the org's
       * counter has fallen behind the numbers already issued — a broken counter, not a race, and
       * silently handing back some other challan would hide it.
       */
      const pg = pgErrorOf(error);
      if (pg?.code !== UNIQUE_VIOLATION || pg.constraint !== LIVE_CHALLAN_CONSTRAINT)
        throw error;

      const winner = await repo.findLiveChallan(shipmentId);
      if (!winner) throw error;
      return winner;
    }
    log?.info(
      { shipmentId, challanNumber: challan.challanNumber, purpose: input.purpose },
      'delivery challan issued',
    );
    return challan;
  };

  /** Hand back the rendered PDF, so the numbered challan gains its file. */
  const attachChallanDocument = async (
    orgId: string,
    shipmentId: string,
    input: AttachChallanDocumentInput,
  ) => {
    await requireSellerShipment(orgId, shipmentId);

    const challan = await repo.findChallanByShipment(orgId, shipmentId);
    if (!challan) {
      throw createError(404, 'This consignment has no challan', {
        code: 'CHALLAN_NOT_FOUND',
      });
    }

    const file = await repo.findOwnDocument(orgId, input.documentId);
    if (!file) {
      throw createError(404, 'File not found', { code: 'DOCUMENT_NOT_FOUND' });
    }

    if (challan.cancelledAt) {
      throw createError(409, `Challan ${challan.challanNumber} has been cancelled`, {
        code: 'CHALLAN_CANCELLED',
      });
    }

    const stored = await repo.attachChallanDocument({
      orgId,
      challanId: challan.id,
      documentId: input.documentId,
      // The S3 KEY, not the url: a url is presigned per request and expires, a key does not.
      fileKey: file.fileKey,
    });
    log?.info(
      { shipmentId, challanNumber: challan.challanNumber },
      'challan document stored',
    );
    return stored!;
  };

  /**
   * Void a numbered challan.
   *
   * The row stays and the number is never reused, so the series can be read end to end and 0003
   * can be accounted for. Voiding also releases the consignment to be edited again.
   */
  const cancelChallan = async (
    orgId: string,
    shipmentId: string,
    input: CancelChallanInput,
    membershipId: string | null,
  ) => {
    const shipment = await requireSellerShipment(orgId, shipmentId);

    /*
     * ONLY BEFORE DISPATCH, the same window as issuing.
     *
     * Once the goods have gone they went on that paper, and the buyer's receipt already carries
     * its number. Voiding it afterwards would clear a number the other party has written down —
     * rewriting a document that is in somebody's hand. A wrong challan that travelled is
     * corrected by a document that supersedes it, not by pretending it never existed.
     */
    if (!isShipmentEditable(shipment.status)) {
      throw createError(
        409,
        `${shipment.shipmentNumber} is ${shipment.status}; its challan travelled with the goods and can no longer be cancelled`,
        { code: 'CHALLAN_CANCEL_TOO_LATE' },
      );
    }

    const live = await repo.findLiveChallan(shipmentId);
    if (!live) {
      throw createError(404, 'No live challan on this consignment', {
        code: 'CHALLAN_NOT_FOUND',
      });
    }

    const cancelled = await repo.cancelChallan({
      orgId,
      challanId: live.id,
      reason: input.reason,
      membershipId,
    });
    if (!cancelled) {
      // Lost the race with another cancel. Already void is the state the caller wanted.
      throw createError(409, 'That challan has already been cancelled', {
        code: 'CHALLAN_ALREADY_CANCELLED',
      });
    }
    log?.warn(
      { shipmentId, challanNumber: cancelled.challanNumber, reason: input.reason },
      'delivery challan cancelled',
    );
    return cancelled;
  };

  /**
   * Whether a live challan pins this consignment.
   *
   * Read by the edit path: a consignment whose challan is in a driver's hand may not have its
   * lines or its addresses changed, because the challan prints them by reading them back.
   */
  const isChallanIssued = async (shipmentId: string): Promise<boolean> =>
    Boolean(await repo.findLiveChallan(shipmentId));

  return {
    listForShipment,
    attachDocument,
    removeDocument,
    issueChallan,
    attachChallanDocument,
    cancelChallan,
    isChallanIssued,
  };
};

export type ShipmentDocumentService = ReturnType<typeof createShipmentDocumentService>;
