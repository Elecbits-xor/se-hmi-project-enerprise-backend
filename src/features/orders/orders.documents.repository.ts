import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  documents,
  globalDocumentKinds,
  shipmentDocuments,
  shipmentEvents,
  shipments,
} from '../../db/schema/index.js';
import { shipmentDocumentKindFix } from '../document-kind/document-kind.code.js';
import { allocateDeliveryChallanNumber } from '../org-codes/org-code.repository.js';
import type {
  DeliveryChallanPurpose,
  ShipmentDocumentKind,
} from '../../shared/constants/constants.js';

/**
 * A paper row joined to the file behind it, and to the challan intent the consignment carries.
 *
 * `cancelledAt` / `cancelReason` are the ROW's own now (docs/46 decision 10): the void trail used
 * to live in `delivery_challans` because cancelling deleted this row outright.
 */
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
  cancelledAt: Date | null;
  cancelReason: string | null;
  // Off the CONSIGNMENT, not the row: one consignment, one challan intent.
  challanPurpose: DeliveryChallanPurpose | null;
  challanNotes: string | null;
};

/**
 * A delivery challan, as the one that issued it reads it back.
 *
 * It is a `shipment_documents` row plus the intent the consignment carries — `delivery_challans`
 * stored only the number, the date, the type and the note, and all four now live on tables that
 * already existed (decision 10). `id` is the PAPER row's id, which is what cancelling stamps.
 *
 * `documentKey` is the S3 key of the rendered PDF, or null for a challan that was numbered and
 * never drawn. It is what `issueChallan` tests to decide whether a render is still owed.
 */
export type IssuedChallanRow = {
  id: string;
  shipmentId: string;
  challanNumber: string;
  challanDate: string;
  purpose: DeliveryChallanPurpose;
  notes: string | null;
  documentId: string | null;
  documentKey: string | null;
  // The row's own `created_at`: decision 10 records it as already equivalent to the challan's
  // `issued_at`, which is why neither of those columns moved.
  createdAt: Date;
  cancelledAt: Date | null;
  cancelReason: string | null;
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

/**
 * Give an attached file the global kind its ROLE on the consignment implies (docs/46 decision 9).
 *
 * The attach path takes an ALREADY-UPLOADED document and used to record only the role, so the
 * file kept whatever kind a general file dialog gave it — Other, by default. The two taxonomies
 * then disagreed on 12 of 14 live rows, which is what made the shipping label, the first role
 * whose kind is not `commercial`, impossible to filter for.
 *
 * FILLS A GAP, NEVER OVERWRITES A DECISION — `shipmentDocumentKindFix` returns null for a kind
 * the uploader chose, and `kind_snapshot` is a snapshot precisely so that choice stands.
 *
 * Writes the SNAPSHOT, which is what every reader filters on; a kind the platform has not seeded
 * leaves the file as it was rather than failing the attach, exactly as `generatedKindSnapshot`
 * does for a generated PDF.
 */
const fileUnderRoleKind = async (
  tx: DbClient,
  input: { documentId: string; orgId: string; kind: ShipmentDocumentKind },
): Promise<void> => {
  const [file] = await tx.orm
    .select({ kindSnapshot: documents.kindSnapshot })
    .from(documents)
    .where(and(eq(documents.id, input.documentId), eq(documents.orgId, input.orgId)))
    .limit(1);
  if (!file) return;

  const wanted = shipmentDocumentKindFix(input.kind, file.kindSnapshot?.code);
  if (!wanted) return;

  const [kind] = await tx.orm
    .select({
      id: globalDocumentKinds.id,
      code: globalDocumentKinds.code,
      name: globalDocumentKinds.name,
    })
    .from(globalDocumentKinds)
    .where(
      and(eq(globalDocumentKinds.code, wanted), eq(globalDocumentKinds.status, 'active')),
    )
    .limit(1);
  if (!kind) return;

  await tx.orm
    .update(documents)
    .set({ kindSnapshot: kind, updatedAt: new Date() })
    .where(eq(documents.id, input.documentId));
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
        cancelledAt: shipmentDocuments.cancelledAt,
        cancelReason: shipmentDocuments.cancelReason,
        challanPurpose: shipments.challanPurpose,
        challanNotes: shipments.challanNotes,
      })
      .from(shipmentDocuments)
      .leftJoin(documents, eq(documents.id, shipmentDocuments.documentId))
      // The consignment, for the challan's type and note. An INNER join: `shipment_id` is NOT
      // NULL and FK-backed, so there is always exactly one.
      .innerJoin(shipments, eq(shipments.id, shipmentDocuments.shipmentId))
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

  /**
   * The live challan on a consignment, if it has one. A cancelled one does not count.
   *
   * `source = 'generated'` is part of the question, not an incidental filter: this answers "is
   * there a challan WE issued", which is what freezes the consignment and what an upload may not
   * replace. A challan somebody else cut and the vendor attached is an uploaded row in the same
   * slot, and is none of this method's business.
   *
   * `doc_number IS NOT NULL` because a challan IS its number. Nothing can produce a generated
   * challan row without one — `issueChallan` writes it in the same statement, and migration 0203
   * backfilled the rows that pre-date it — so a row missing it is a fault, and failing loudly on
   * the partial unique beats quietly issuing a second number beside it.
   */
  findLiveChallan: async (shipmentId: string): Promise<IssuedChallanRow | undefined> => {
    const [row] = await db.orm
      .select({
        id: shipmentDocuments.id,
        shipmentId: shipmentDocuments.shipmentId,
        challanNumber: shipmentDocuments.docNumber,
        challanDate: shipmentDocuments.docDate,
        purpose: shipments.challanPurpose,
        notes: shipments.challanNotes,
        documentId: shipmentDocuments.documentId,
        documentKey: documents.filekey,
        createdAt: shipmentDocuments.createdAt,
        cancelledAt: shipmentDocuments.cancelledAt,
        cancelReason: shipmentDocuments.cancelReason,
      })
      .from(shipmentDocuments)
      .innerJoin(shipments, eq(shipments.id, shipmentDocuments.shipmentId))
      .leftJoin(documents, eq(documents.id, shipmentDocuments.documentId))
      .where(
        and(
          eq(shipmentDocuments.shipmentId, shipmentId),
          eq(shipmentDocuments.kind, 'delivery_challan'),
          eq(shipmentDocuments.source, 'generated'),
          isNull(shipmentDocuments.cancelledAt),
          isNotNull(shipmentDocuments.docNumber),
        ),
      )
      .limit(1);
    if (!row) return undefined;
    /*
     * `challan_purpose` and `doc_date` are nullable in the schema and never null on a row this
     * query returns: issuing writes all three in one transaction. Narrowed here rather than
     * asserted, so a row that somehow lacks one reads as a challan with no stated intent instead
     * of crashing the render.
     */
    return {
      ...row,
      challanNumber: row.challanNumber!,
      challanDate: row.challanDate ?? '',
      purpose: row.purpose ?? 'others',
    };
  },

  /**
   * Number a challan and record it, in ONE transaction.
   *
   * The number comes from the org's own counter and is released by a rollback, so a failure here
   * cannot leave a gap in a series an auditor reads.
   *
   * ONE row now, where this used to write two: the `delivery_challans` row that held the number,
   * the date, the type and the note, and the `shipment_documents` row that pointed at it. All
   * four facts now live on tables that already existed (docs/46 decision 10) — the first two on
   * the paper row, the last two on the consignment.
   */
  issueChallan: async (input: {
    orgId: string;
    shipmentId: string;
    purpose: DeliveryChallanPurpose;
    notes: string | null;
    membershipId: string | null;
  }): Promise<IssuedChallanRow> =>
    db.transaction(async (tx) => {
      const now = new Date();
      const challanNumber = await allocateDeliveryChallanNumber(tx, input.orgId, now);
      /*
       * The date the goods move, which is today. Not the client's to choose: a challan
       * back-dated by a day is a different financial period's document.
       *
       * LOCAL calendar day, not UTC. `financialYear()` reads the local month, so taking the day
       * from `toISOString()` disagreed with it for every challan issued between midnight and
       * 05:30 IST — and at the boundary it dated the first document of 2026-27 in the previous
       * financial year while numbering it from the new series.
       */
      const challanDate = localDay(now);

      /*
       * Upsert on the LIVE slot, not on `(shipment_id, kind)` outright: voided rows now stay in
       * the table beside the live one, and the partial index is what they are excluded from. A
       * conflict therefore means something LIVE already holds the slot — in practice an uploaded
       * challan the vendor attached, which issuing ours replaces, exactly as before.
       */
      const [row] = await tx.orm
        .insert(shipmentDocuments)
        .values({
          orgId: input.orgId,
          shipmentId: input.shipmentId,
          kind: 'delivery_challan',
          source: 'generated',
          docNumber: challanNumber,
          docDate: challanDate,
          createdByMembershipId: input.membershipId,
        })
        .onConflictDoUpdate({
          target: [shipmentDocuments.shipmentId, shipmentDocuments.kind],
          targetWhere: isNull(shipmentDocuments.cancelledAt),
          set: {
            source: 'generated',
            docNumber: challanNumber,
            docDate: challanDate,
            // The file belonged to whatever held the slot before; ours is not drawn yet.
            documentId: null,
            updatedAt: now,
          },
        })
        .returning({ id: shipmentDocuments.id, createdAt: shipmentDocuments.createdAt });

      /*
       * The consignment carries the number, the type and the note.
       *
       * The number is what the dispatch bridge stamps onto the customer's receipt, so the gate
       * reads a challan number nobody had to retype. The type and the note are what the challan
       * PRINTS, read back at render time — `buildDeliveryChallan` already reads everything else
       * from the consignment.
       */
      await tx.orm
        .update(shipments)
        .set({
          challanNumber,
          // `shipments.challan_date` is a timestamp while the document's own is a DATE — the
          // document belongs to a day, the consignment column records a moment.
          challanDate: now,
          challanPurpose: input.purpose,
          challanNotes: input.notes,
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
        description: `Delivery challan ${challanNumber} issued`,
        occurredAt: await dbNow(tx),
        actorMembershipId: input.membershipId,
      });

      return {
        id: row!.id,
        shipmentId: input.shipmentId,
        challanNumber,
        challanDate,
        purpose: input.purpose,
        notes: input.notes,
        documentId: null,
        documentKey: null,
        createdAt: row!.createdAt,
        cancelledAt: null,
        cancelReason: null,
      };
    }),

  /** Hang the rendered PDF on the challan's paper row. */
  attachChallanDocument: async (input: {
    orgId: string;
    challanId: string;
    documentId: string;
    fileKey: string;
  }): Promise<{ documentId: string; documentKey: string } | undefined> => {
    const [row] = await db.orm
      .update(shipmentDocuments)
      .set({ documentId: input.documentId, updatedAt: new Date() })
      .where(
        and(
          eq(shipmentDocuments.id, input.challanId),
          eq(shipmentDocuments.orgId, input.orgId),
        ),
      )
      .returning({ id: shipmentDocuments.id });
    return row ? { documentId: input.documentId, documentKey: input.fileKey } : undefined;
  },

  /**
   * Void a numbered challan. The row STAYS — stamped rather than deleted — so the series can be
   * read end to end and 0003 can be accounted for.
   *
   * This is the change the partial unique index exists for. Cancelling used to DELETE the row,
   * because `(shipment_id, kind)` was unconditionally unique and a re-issue needed the slot
   * free; the void trail then lived only in `delivery_challans`, which is the table being
   * retired.
   */
  cancelChallan: async (input: {
    orgId: string;
    challanId: string;
    reason: string;
    membershipId?: string | null;
  }): Promise<IssuedChallanRow | undefined> =>
    db.transaction(async (tx) => {
      const now = new Date();
      // `cancelled_at IS NULL` is part of the WHERE, not checked first: that makes the void
      // atomic, so two cancels racing produce one winner and the loser updates nothing.
      const [row] = await tx.orm
        .update(shipmentDocuments)
        .set({ cancelledAt: now, cancelReason: input.reason, updatedAt: now })
        .where(
          and(
            eq(shipmentDocuments.id, input.challanId),
            eq(shipmentDocuments.orgId, input.orgId),
            eq(shipmentDocuments.source, 'generated'),
            isNull(shipmentDocuments.cancelledAt),
          ),
        )
        .returning({
          id: shipmentDocuments.id,
          shipmentId: shipmentDocuments.shipmentId,
          challanNumber: shipmentDocuments.docNumber,
          challanDate: shipmentDocuments.docDate,
          documentId: shipmentDocuments.documentId,
          createdAt: shipmentDocuments.createdAt,
        });
      if (!row) return undefined;

      /*
       * The consignment must stop claiming a voided challan.
       *
       * `issueChallan` stamps the number on because the dispatch bridge copies it onto the
       * buyer's receipt; leaving it after a void let a consignment be dispatched carrying a
       * cancelled challan number, which the gate would then record. The type and the note go
       * with it, and with the loss decision 10 records: the voided ROW survives, its intent does
       * not, and the rendered PDF is where that intent is kept.
       *
       * Read back BEFORE the update clears them, so the caller can still log what was voided.
       */
      const [consignment] = await tx.orm
        .select({
          purpose: shipments.challanPurpose,
          notes: shipments.challanNotes,
        })
        .from(shipments)
        .where(eq(shipments.id, row.shipmentId))
        .limit(1);

      await tx.orm
        .update(shipments)
        .set({
          challanNumber: null,
          challanDate: null,
          challanPurpose: null,
          challanNotes: null,
          updatedAt: now,
        })
        .where(
          and(eq(shipments.id, row.shipmentId), eq(shipments.sellerOrgId, input.orgId)),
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

      return {
        id: row.id,
        shipmentId: row.shipmentId,
        challanNumber: row.challanNumber ?? '',
        challanDate: row.challanDate ?? '',
        purpose: consignment?.purpose ?? 'others',
        notes: consignment?.notes ?? null,
        documentId: row.documentId,
        documentKey: null,
        createdAt: row.createdAt,
        cancelledAt: now,
        cancelReason: input.reason,
      };
    }),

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
          // The LIVE slot. `targetWhere` is not decoration: the unique is partial now, and an
          // ON CONFLICT that does not name the same predicate matches no constraint at all and
          // fails outright rather than falling back to an insert.
          target: [shipmentDocuments.shipmentId, shipmentDocuments.kind],
          targetWhere: isNull(shipmentDocuments.cancelledAt),
          set: {
            source: 'uploaded',
            documentId: input.documentId,
            docNumber: ownsItsNumber ? input.docNumber : null,
            docDate: ownsItsNumber ? input.docDate : null,
            updatedAt: now,
          },
        })
        .returning();

      // The file's own kind, from the role it has just been given (docs/46 decision 9).
      await fileUnderRoleKind(tx, {
        documentId: input.documentId,
        orgId: input.orgId,
        kind: input.kind,
      });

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

  /**
   * File the DEFAULT-size shipping label as the consignment's label row (docs/46 decision 8).
   *
   * ONE row per consignment, pointing at the 4x6 render the `ready` and `dispatch` triggers
   * produce. That is THE label for the consignment. Reprints on other stock are still rendered
   * and still stored in `documents` under their own key, but are NOT filed: printing the same
   * label on different paper is an operational act, not a second document — and filing them
   * would break the one-row-per-role invariant the screen relies on.
   *
   * `doc_number` and `doc_date` stay null. `doc_number` is described as the one home for all
   * three numbers — the portal's e-way bill number, the accounting system's invoice number, our
   * own challan number — and a label has no number of its own. Its identity is the shipment
   * number already printed on it.
   */
  fileShippingLabel: async (input: {
    orgId: string;
    shipmentId: string;
    documentId: string;
    membershipId: string | null;
  }): Promise<void> => {
    await db.orm
      .insert(shipmentDocuments)
      .values({
        orgId: input.orgId,
        shipmentId: input.shipmentId,
        kind: 'shipping_label',
        source: 'generated',
        documentId: input.documentId,
        createdByMembershipId: input.membershipId,
      })
      .onConflictDoUpdate({
        // The LIVE slot, named exactly as the partial index is. The label is re-rendered on
        // dispatch, so the second trigger must UPDATE this row rather than duplicate it.
        target: [shipmentDocuments.shipmentId, shipmentDocuments.kind],
        targetWhere: isNull(shipmentDocuments.cancelledAt),
        set: { documentId: input.documentId, updatedAt: new Date() },
      });
  },

  /**
   * The commercial invoice reference an INTERNATIONAL label prints where a domestic one prints
   * the e-way bill (docs/46 decision 6).
   *
   * Read from the tax invoice attached to the consignment, which is the only place a number
   * cut by the accounting system is recorded — `attachDocument` puts it in `doc_number`
   * precisely because the consignment has no column for it. Null where none is attached yet,
   * and the regulatory line is then simply absent rather than blank.
   */
  findTaxInvoiceNumber: async (shipmentId: string): Promise<string | null> => {
    const [row] = await db.orm
      .select({ docNumber: shipmentDocuments.docNumber })
      .from(shipmentDocuments)
      .where(
        and(
          eq(shipmentDocuments.shipmentId, shipmentId),
          eq(shipmentDocuments.kind, 'tax_invoice'),
          isNull(shipmentDocuments.cancelledAt),
        ),
      )
      .limit(1);
    return row?.docNumber ?? null;
  },

  /** One paper row, so what may be done with it is known BEFORE anything is done. */
  findDocumentRow: async (orgId: string, shipmentId: string, id: string) => {
    const [row] = await db.orm
      .select({
        id: shipmentDocuments.id,
        kind: shipmentDocuments.kind,
        source: shipmentDocuments.source,
      })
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
