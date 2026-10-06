import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  deliveryChallans,
  documents,
  shipmentDocuments,
  shipmentEvents,
  shipments,
} from '../../db/schema/index.js';
import {
  allocateDeliveryChallanNumber,
  orgCodeKey,
} from '../org-codes/org-code.repository.js';
import type {
  DeliveryChallanPurpose,
  ShipmentDocumentKind,
} from '../../shared/constants/constants.js';

/** A paper row joined to the file behind it, and to the challan when it is one of ours. */
export type ShipmentDocumentRowWithFile = {
  id: string;
  kind: ShipmentDocumentKind;
  source: 'uploaded' | 'generated';
  docNumber: string | null;
  docDate: string | null;
  documentId: string | null;
  filename: string | null;
  fileKey: string | null;
  createdAt: Date;
  challanId: string | null;
  challanPurpose: DeliveryChallanPurpose | null;
  challanNotes: string | null;
  challanCancelledAt: Date | null;
  challanCancelReason: string | null;
};

/**
 * The paperwork plane of a consignment (docs/40): the files attached to it, and the one document
 * we issue ourselves.
 *
 * Its own module rather than more weight on `orders.shipment.repository.ts`, which is already the
 * largest file in the feature and is about allocation and the lifecycle — a different question
 * from "what paper travels with this".
 */
/**
 * The DATABASE's clock, so a timeline entry cannot be stamped before the row it describes.
 *
 * The same reasoning as the consignment repository's own copy: an application clock that is
 * seconds ahead of Postgres puts an event in the future of its own transaction.
 */
/** A date as its LOCAL calendar day, `2026-10-05`, matching how `financialYear()` reads one. */
const localDay = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const dbNow = async (tx: DbClient): Promise<Date> => {
  const [row] = await tx.query<{ now: Date }>('select now() as now');
  return row.now;
};

export const createShipmentDocumentRepository = (db: DbClient) => ({
  /**
   * Every paper on one consignment, oldest first.
   *
   * The file is a LEFT join: a challan exists from the moment it is numbered, and gains its PDF
   * only when the renderer hands one back. Scoped by shipment alone because the caller has
   * already proved it may read the consignment — a vendor through `seller_org_id`, a customer
   * through `org_id` — and re-deriving that here would let the two paths drift apart.
   */
  listForShipment: async (shipmentId: string): Promise<ShipmentDocumentRowWithFile[]> =>
    db.orm
      .select({
        id: shipmentDocuments.id,
        kind: shipmentDocuments.kind,
        source: shipmentDocuments.source,
        docNumber: shipmentDocuments.docNumber,
        docDate: shipmentDocuments.docDate,
        documentId: shipmentDocuments.documentId,
        filename: documents.filename,
        fileKey: documents.filekey,
        createdAt: shipmentDocuments.createdAt,
        challanId: deliveryChallans.id,
        challanPurpose: deliveryChallans.purpose,
        challanNotes: deliveryChallans.notes,
        challanCancelledAt: deliveryChallans.cancelledAt,
        challanCancelReason: deliveryChallans.cancelReason,
      })
      .from(shipmentDocuments)
      .leftJoin(documents, eq(documents.id, shipmentDocuments.documentId))
      .leftJoin(
        deliveryChallans,
        eq(deliveryChallans.id, shipmentDocuments.deliveryChallanId),
      )
      .where(eq(shipmentDocuments.shipmentId, shipmentId))
      .orderBy(asc(shipmentDocuments.createdAt)),

  /** The same list for several consignments at once, so an order detail issues one query. */
  listForShipments: async (shipmentIds: string[]) => {
    if (shipmentIds.length === 0) return [];
    return db.orm
      .select({
        shipmentId: shipmentDocuments.shipmentId,
        kind: shipmentDocuments.kind,
        docNumber: shipmentDocuments.docNumber,
      })
      .from(shipmentDocuments)
      .where(
        sql`${shipmentDocuments.shipmentId} = ANY(${sql.param(shipmentIds)}::uuid[])`,
      );
  },

  /**
   * The consignment, as the seller. Returns undefined for another org's, which is what makes a
   * forged shipment id a 404 rather than a leak.
   */
  findSellerShipment: async (orgId: string, shipmentId: string) => {
    const [row] = await db.orm
      .select({
        id: shipments.id,
        status: shipments.status,
        shipmentNumber: shipments.shipmentNumber,
        orderId: shipments.orderId,
      })
      .from(shipments)
      .where(and(eq(shipments.id, shipmentId), eq(shipments.sellerOrgId, orgId)))
      .limit(1);
    return row;
  },

  /** A file this org owns AND uploaded through its VENDOR face. Null for anything else. */
  findOwnDocument: async (orgId: string, documentId: string) => {
    const [row] = await db.orm
      .select({
        id: documents.id,
        filename: documents.filename,
        fileKey: documents.filekey,
      })
      .from(documents)
      .where(
        and(
          eq(documents.id, documentId),
          eq(documents.orgId, orgId),
          /*
           * The FACE matters, not just the org. Document reads are scoped by
           * `(org_id, portal_type)` everywhere else, so a file uploaded through the customer
           * tree is invisible to the vendor tree of the SAME org — checking only the org let
           * such a file be attached here and then never opened again. The composite FK does not
           * catch it: it guards the org, not the face.
           */
          eq(documents.portalType, 'vendor'),
        ),
      )
      .limit(1);
    return row;
  },

  /** The live challan on a consignment, if it has one. A cancelled one does not count. */
  findLiveChallan: async (shipmentId: string) => {
    const [row] = await db.orm
      .select()
      .from(deliveryChallans)
      .where(
        and(
          eq(deliveryChallans.shipmentId, shipmentId),
          isNull(deliveryChallans.cancelledAt),
        ),
      )
      .limit(1);
    return row;
  },

  /** The challan on a consignment whatever its state — what a cancel or a render looks up. */
  findChallanByShipment: async (orgId: string, shipmentId: string) => {
    const [row] = await db.orm
      .select()
      .from(deliveryChallans)
      .where(
        and(
          eq(deliveryChallans.shipmentId, shipmentId),
          eq(deliveryChallans.orgId, orgId),
          // Not optional. Voided challans pile up beside the live one now that uniqueness is
          // partial, so without this the render could land on a cancelled document and the live
          // one would stay file-less for ever.
          isNull(deliveryChallans.cancelledAt),
        ),
      )
      .orderBy(desc(deliveryChallans.issuedAt))
      .limit(1);
    return row;
  },

  /**
   * Number a challan and record it, in ONE transaction with its index row.
   *
   * The number comes from the org's own counter and is released by a rollback, so a failure here
   * cannot leave a gap in a series an auditor reads. The `shipment_documents` row is written in
   * the same breath because a numbered challan that no screen lists is a document nobody can
   * find.
   */
  issueChallan: async (input: {
    orgId: string;
    shipmentId: string;
    purpose: DeliveryChallanPurpose;
    notes: string | null;
    membershipId: string | null;
  }) =>
    db.transaction(async (tx) => {
      const now = new Date();
      const challanNumber = await allocateDeliveryChallanNumber(tx, input.orgId, now);

      const [challan] = await tx.orm
        .insert(deliveryChallans)
        .values({
          orgId: input.orgId,
          shipmentId: input.shipmentId,
          challanNumber,
          challanNumberKey: orgCodeKey(challanNumber),
          /*
           * The date the goods move, which is today. Not the client's to choose: a challan
           * back-dated by a day is a different financial period's document.
           *
           * LOCAL calendar day, not UTC. `financialYear()` reads the local month, so taking the
           * day from `toISOString()` disagreed with it for every challan issued between midnight
           * and 05:30 IST — and at the boundary it dated the first document of 2026-27 in the
           * previous financial year while numbering it from the new series.
           */
          challanDate: localDay(now),
          purpose: input.purpose,
          notes: input.notes,
          issuedByMembershipId: input.membershipId,
        })
        .returning();

      // Upsert, because re-issuing after a cancellation finds the voided challan's index row
      // still in the slot. The list shows the LIVE challan; the cancelled one stays in
      // `delivery_challans` where the series can still be read end to end.
      await tx.orm
        .insert(shipmentDocuments)
        .values({
          orgId: input.orgId,
          shipmentId: input.shipmentId,
          kind: 'delivery_challan',
          source: 'generated',
          deliveryChallanId: challan!.id,
          createdByMembershipId: input.membershipId,
        })
        .onConflictDoUpdate({
          target: [shipmentDocuments.shipmentId, shipmentDocuments.kind],
          set: {
            source: 'generated',
            deliveryChallanId: challan!.id,
            documentId: null,
            updatedAt: now,
          },
        });

      // The consignment carries the number too: it is what the dispatch bridge stamps onto the
      // customer's receipt, so the gate reads a challan number nobody had to retype.
      await tx.orm
        .update(shipments)
        .set({
          challanNumber: challan!.challanNumber,
          // `shipments.challan_date` is a timestamp while the challan's own is a DATE — the
          // document belongs to a day, the consignment column records a moment.
          challanDate: now,
          updatedAt: now,
        })
        .where(
          and(eq(shipments.id, input.shipmentId), eq(shipments.sellerOrgId, input.orgId)),
        );

      /*
       * On the consignment's own timeline, in the same transaction as the number.
       *
       * `shipment_events` is this plane's audit trail — there is no general `audit_log` table —
       * and allocating a legal document number is exactly what it exists to record. Written here
       * rather than by the service so a rollback takes the entry with the number it describes.
       */
      await tx.orm.insert(shipmentEvents).values({
        shipmentId: input.shipmentId,
        code: 'note',
        source: 'vendor',
        description: `Delivery challan ${challan!.challanNumber} issued`,
        occurredAt: await dbNow(tx),
        actorMembershipId: input.membershipId,
      });

      return challan!;
    }),

  /** Hang the rendered PDF on a numbered challan, and on its index row. */
  attachChallanDocument: async (input: {
    orgId: string;
    challanId: string;
    documentId: string;
    fileKey: string;
  }) =>
    db.transaction(async (tx) => {
      const now = new Date();
      const [challan] = await tx.orm
        .update(deliveryChallans)
        .set({ documentKey: input.fileKey, documentGeneratedAt: now, updatedAt: now })
        .where(
          and(
            eq(deliveryChallans.id, input.challanId),
            eq(deliveryChallans.orgId, input.orgId),
          ),
        )
        .returning();

      await tx.orm
        .update(shipmentDocuments)
        .set({ documentId: input.documentId, updatedAt: now })
        .where(
          and(
            eq(shipmentDocuments.deliveryChallanId, input.challanId),
            eq(shipmentDocuments.orgId, input.orgId),
          ),
        );

      return challan;
    }),

  /** Void a numbered challan. The row stays, so the series can be read end to end. */
  cancelChallan: async (input: {
    orgId: string;
    challanId: string;
    reason: string;
    membershipId?: string | null;
  }) =>
    db.transaction(async (tx) => {
      const now = new Date();
      // `cancelled_at IS NULL` is part of the WHERE, not checked first: that makes the void
      // atomic, so two cancels racing produce one winner and the loser updates nothing.
      const [row] = await tx.orm
        .update(deliveryChallans)
        .set({ cancelledAt: now, cancelReason: input.reason, updatedAt: now })
        .where(
          and(
            eq(deliveryChallans.id, input.challanId),
            eq(deliveryChallans.orgId, input.orgId),
            isNull(deliveryChallans.cancelledAt),
          ),
        )
        .returning();
      if (!row) return undefined;

      /*
       * The consignment must stop claiming a voided number.
       *
       * `issueChallan` stamps it on because the dispatch bridge copies it onto the buyer's
       * receipt; leaving it after a void let a consignment be dispatched carrying a cancelled
       * challan number, which the gate would then record. Its index row goes too, freeing the
       * slot for a re-issue or an upload.
       */
      await tx.orm
        .update(shipments)
        .set({ challanNumber: null, challanDate: null, updatedAt: now })
        .where(
          and(eq(shipments.id, row.shipmentId), eq(shipments.sellerOrgId, input.orgId)),
        );

      await tx.orm
        .delete(shipmentDocuments)
        .where(
          and(
            eq(shipmentDocuments.deliveryChallanId, row.id),
            eq(shipmentDocuments.orgId, input.orgId),
          ),
        );

      // Voiding a numbered document is the entry an auditor looks for when the series skips.
      await tx.orm.insert(shipmentEvents).values({
        shipmentId: row.shipmentId,
        code: 'note',
        source: 'vendor',
        description: `Delivery challan ${row.challanNumber} cancelled: ${input.reason}`,
        occurredAt: await dbNow(tx),
        actorMembershipId: input.membershipId ?? null,
      });

      return row;
    }),

  /** Attach a file someone else issued. Upsert, so re-filing a corrected scan replaces it. */
  /**
   * Attach a file somebody else issued. Upsert, so re-filing a corrected scan replaces it.
   *
   * WHERE THE NUMBER LANDS DEPENDS ON THE KIND, because two of the three already have a column.
   * `shipments.challan_number` is what the dispatch bridge copies onto the buyer's receipt, and
   * `shipments.e_way_bill_number` is typed at dispatch beside its validity. Writing a second copy
   * onto this row would be a second answer to the same question, so `doc_number` is left for the
   * ONE document the consignment has no column for: the tax invoice.
   */
  attachDocument: async (input: {
    orgId: string;
    shipmentId: string;
    kind: ShipmentDocumentKind;
    documentId: string;
    docNumber: string | null;
    docDate: string | null;
    membershipId: string | null;
  }) =>
    db.transaction(async (tx) => {
      const ownsItsNumber = input.kind === 'tax_invoice';
      const now = new Date();

      const [row] = await tx.orm
        .insert(shipmentDocuments)
        .values({
          orgId: input.orgId,
          shipmentId: input.shipmentId,
          kind: input.kind,
          source: 'uploaded',
          documentId: input.documentId,
          docNumber: ownsItsNumber ? input.docNumber : null,
          docDate: ownsItsNumber ? input.docDate : null,
          createdByMembershipId: input.membershipId,
        })
        .onConflictDoUpdate({
          target: [shipmentDocuments.shipmentId, shipmentDocuments.kind],
          set: {
            source: 'uploaded',
            documentId: input.documentId,
            deliveryChallanId: null,
            docNumber: ownsItsNumber ? input.docNumber : null,
            docDate: ownsItsNumber ? input.docDate : null,
            updatedAt: now,
          },
        })
        .returning();

      /*
       * A challan cut elsewhere must reach the consignment exactly as one we issued does.
       * Without this the gate sees a number for an issued challan and nothing for an uploaded
       * one — the same document behaving differently by who produced it.
       */
      if (input.kind === 'delivery_challan') {
        await tx.orm
          .update(shipments)
          .set({
            challanNumber: input.docNumber,
            challanDate: input.docDate ? new Date(input.docDate) : null,
            updatedAt: now,
          })
          .where(
            and(
              eq(shipments.id, input.shipmentId),
              eq(shipments.sellerOrgId, input.orgId),
            ),
          );
      }

      return row!;
    }),

  /** Remove an attached file. Scoped by org so one tenant cannot detach another's paperwork. */
  /** One paper row, so what may be done with it is known BEFORE anything is done. */
  findDocumentRow: async (orgId: string, shipmentId: string, id: string) => {
    const [row] = await db.orm
      .select({ id: shipmentDocuments.id, source: shipmentDocuments.source })
      .from(shipmentDocuments)
      .where(
        and(
          eq(shipmentDocuments.id, id),
          eq(shipmentDocuments.shipmentId, shipmentId),
          eq(shipmentDocuments.orgId, orgId),
        ),
      )
      .limit(1);
    return row;
  },

  /**
   * Remove an UPLOADED file.
   *
   * `source = 'uploaded'` is part of the WHERE, not a check on the result. It used to be the
   * latter, and the DELETE had already committed by the time the generated challan was refused —
   * so the request failed AND destroyed the challan's index row, which nothing could rebuild
   * without burning a second number out of the series.
   */
  removeDocument: async (orgId: string, shipmentId: string, id: string) =>
    db.transaction(async (tx) => {
      const [row] = await tx.orm
        .delete(shipmentDocuments)
        .where(
          and(
            eq(shipmentDocuments.id, id),
            eq(shipmentDocuments.shipmentId, shipmentId),
            eq(shipmentDocuments.orgId, orgId),
            eq(shipmentDocuments.source, 'uploaded'),
          ),
        )
        .returning({ id: shipmentDocuments.id, kind: shipmentDocuments.kind });
      if (!row) return undefined;

      // The mirror of the attach: a consignment must not keep claiming a challan whose file
      // has just been taken off it.
      if (row.kind === 'delivery_challan') {
        await tx.orm
          .update(shipments)
          .set({ challanNumber: null, challanDate: null, updatedAt: new Date() })
          .where(and(eq(shipments.id, shipmentId), eq(shipments.sellerOrgId, orgId)));
      }

      return row;
    }),
});

export type ShipmentDocumentRepository = ReturnType<
  typeof createShipmentDocumentRepository
>;
