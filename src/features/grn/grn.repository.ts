import { and, asc, desc, eq, gte, ilike, inArray, lte, ne, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import {
  type GrnLineRow,
  type GrnRow,
  grnLines,
  grnNumberSequences,
  grns,
  inventoryItemEvents,
  inventoryItemPackagings,
  inventoryItems,
  inwardLines,
  inwards,
} from '../../db/schema/index.js';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import type {
  ComponentPackagingType,
  GrnStatus,
} from '../../shared/constants/constants.js';
import {
  allocateInternalPartNumber,
  recordEvent,
} from '../inventory/inventory.repository.js';

/**
 * GRN data access — the only place this feature touches the DB.
 *
 * Reads `inwards` and `inward_lines` as well as its own tables: creating a document validates against
 * its receipt, and a carton's quantity keeps the receipt line's total in step. That direction of
 * reach is the house pattern here (auth reads relationships, assembly reads rfq), and it is not a
 * module cycle — the inward feature asks the same question of the `grns` TABLE rather than importing
 * this file.
 */

/** A GRN header with the two facts about its receipt that a client would otherwise re-fetch. */
export type GrnWithInward = GrnRow & {
  inwardNumber: string;
  vendorName: string | null;
};

/** A package row plus the identity read through its receipt line. */
export type GrnLineWithPart = GrnLineRow & {
  mpn: string | null;
  manufacturer: string | null;
  description: string | null;
};

/** A list row plus the roll-ups the table renders, computed in SQL. */
export type GrnSummaryRow = GrnWithInward & {
  lineCount: number;
  receivedQtyTotal: number;
};

/** One package to label. */
export type NewGrnLine = {
  inwardLineId: string;
  lotNumber: string | null;
  packaging?: ComponentPackagingType | null;
  receivedQty: number;
};

/**
 * Why a GRN could not be cut. Returned rather than thrown so the service owns the HTTP mapping,
 * and computed INSIDE the locked transaction, which is the only place the arithmetic is safe.
 */
export type GrnRefusal =
  | { reason: 'lines_not_on_inward'; ids: string[] }
  | { reason: 'already_has_grn'; grnNumber: string; status: GrnStatus };

const GRN_NUMBER_PAD = 6;

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

export type GrnConflict = 'grnNumber';

/** Name a unique violation on the number series. Unreachable in normal operation — the counter
 *  only moves forward and no endpoint accepts a number — but better a named 409 than a 500. */
export const grnConflictOf = (err: unknown): GrnConflict | undefined => {
  const pgError = pgErrorOf(err);
  if (pgError?.code !== UNIQUE_VIOLATION) return undefined;
  return pgError.constraint === 'uq_grns_org_number' ? 'grnNumber' : undefined;
};

/**
 * Allocate the org's next GRN number — atomic, gap-free, concurrency-safe.
 *
 * Same upsert-then-bump as the receipt and internal-part-number counters, and for the same
 * reason it takes the transaction rather than the pool: the number is allocated in the SAME
 * transaction that inserts the document, so a rollback releases it.
 */
const allocateGrnNumber = async (tx: DbClient, orgId: string): Promise<string> => {
  const [row] = await tx.orm
    .insert(grnNumberSequences)
    .values({ orgId, nextValue: 1 })
    .onConflictDoUpdate({
      target: grnNumberSequences.orgId,
      set: { nextValue: sql`${grnNumberSequences.nextValue} + 1`, updatedAt: new Date() },
    })
    .returning({
      value: grnNumberSequences.nextValue,
      prefix: grnNumberSequences.prefix,
    });

  return `${row.prefix}${String(row.value).padStart(GRN_NUMBER_PAD, '0')}`;
};

/**
 * The packaging form stock is credited to when the source does not record one.
 *
 * Receiving knows a UNIT (pieces, panels), not a packaging form, and the two answer different
 * questions — `component_packaging` describes how material is supplied, not how much of it there
 * is. `bulk` is the honest member for "arrived without a declared form"; a later flow that captures
 * reel or tray can credit the right one and the two rows sit side by side, which is exactly what
 * the per-form grain is for.
 */
const RECEIVED_PACKAGING = 'bulk' as const;

/**
 * Recompute a receipt line's received total from the cartons recorded against it.
 *
 * The count is DERIVED, not entered separately. A carton is the unit somebody physically opens and
 * counts, so its quantity is the fact; the line's total is arithmetic over those. Keeping it derived
 * removes the whole class of disagreement where a line says 100 and its cartons say 122 — and it is
 * why correcting a carton after opening it needs no second edit anywhere else.
 *
 * Cancelled documents are excluded: a voided GRN's cartons are not evidence of anything.
 */
const syncReceivedQty = async (
  tx: DbClient,
  orgId: string,
  inwardLineIds: string[],
): Promise<void> => {
  if (!inwardLineIds.length) return;

  await tx.orm
    .update(inwardLines)
    .set({
      receivedQty: sql`coalesce((
        select sum(${grnLines.receivedQty})::int
          from ${grnLines}
          join ${grns} on ${grns.id} = ${grnLines.grnId}
         where ${grnLines.inwardLineId} = ${inwardLines.id}
           and ${grns.status} <> 'cancelled'
      ), 0)`,
      updatedAt: new Date(),
    })
    .where(and(eq(inwardLines.orgId, orgId), inArray(inwardLines.id, inwardLineIds)));
};

/**
 * Credit one package's quantity to stock, creating the part and its form if this is the first time
 * the org has seen them.
 *
 * Returns null when the line cannot be stocked. Stock is keyed by MPN — `inventory_items.mpn` and
 * `mpn_key` are both NOT NULL — so material identified only by a description has nothing to key on.
 * Inventing a key from free text would merge every unlabelled bag into one part, so those are
 * skipped and reported instead.
 *
 * Runs inside the caller's transaction, so a failure anywhere rolls back the document too: a GRN
 * that exists without its stock movement, or the reverse, is worse than neither.
 */
const postToStock = async (
  tx: DbClient,
  args: {
    orgId: string;
    line: {
      id: string;
      mpn: string | null;
      manufacturer: string | null;
      componentId: string | null;
    };
    packaging?: ComponentPackagingType | null;
    quantity: number;
    membershipId: string;
    trace: {
      grnId: string;
      grnNumber: string;
      grnLineId: string;
      lotNumber: string | null;
    };
  },
): Promise<string | null> => {
  const { orgId, line, packaging: inputPackaging, quantity, membershipId, trace } = args;
  if (!line.mpn) return null;

  const packaging = inputPackaging ?? RECEIVED_PACKAGING;
  const mpnKey = normalizeMpn(line.mpn);

  /**
   * The part, found or created.
   *
   * Looked up FIRST, and a number allocated only when one has to be inserted. Allocating up front
   * and letting the upsert discard it on conflict burns a number from the org's counter on every
   * receipt of a part it already stocks — the counter runs ahead of the parts that exist, and the
   * series stops being the gap-free thing it claims to be.
   *
   * The upsert is still an upsert, because look-then-insert races another transaction receiving the
   * same MPN. That case discards one number, which is rare; the previous shape did it every time.
   */
  const [existing] = await tx.orm
    .select({ id: inventoryItems.id })
    .from(inventoryItems)
    .where(and(eq(inventoryItems.orgId, orgId), eq(inventoryItems.mpnKey, mpnKey)))
    .limit(1);

  let item = existing;
  if (!item) {
    const internalPartNumber = await allocateInternalPartNumber(tx, orgId);
    [item] = await tx.orm
      .insert(inventoryItems)
      .values({
        orgId,
        mpnKey,
        mpn: line.mpn,
        manufacturer: line.manufacturer,
        componentId: line.componentId,
        internalPartNumber,
        internalPartNumberKey: internalPartNumber.trim().toLowerCase(),
        createdByMembershipId: membershipId,
      })
      .onConflictDoUpdate({
        target: [inventoryItems.orgId, inventoryItems.mpnKey],
        set: { updatedAt: new Date() },
      })
      .returning({ id: inventoryItems.id });
  }

  // `currency` and `price_breaks` are NOT NULL but receiving knows no price. A single rung at zero
  // is the sanctioned way to say that here — the inventory schema allows `unitPrice: 0` precisely
  // so nobody has to invent a figure for stock that arrived without one.
  await tx.orm
    .insert(inventoryItemPackagings)
    .values({
      inventoryItemId: item.id,
      orgId,
      packaging,
      stock: quantity,
      currency: 'INR',
      priceBreaks: [{ qty: 1, unitPrice: 0 }],
    })
    .onConflictDoUpdate({
      target: [
        inventoryItemPackagings.inventoryItemId,
        inventoryItemPackagings.packaging,
      ],
      // Incremented in SQL, not read-then-written: the addition happens in the database so two
      // concurrent credits cannot both start from the same figure.
      set: {
        stock: sql`${inventoryItemPackagings.stock} + ${quantity}`,
        updatedAt: new Date(),
      },
    });

  // Traceability goes in `details` because `inventory_item_events` has no column for it. Weaker
  // than a foreign key — nothing stops the referenced row being deleted — and the reason a
  // `grn_line_id` column is the next additive migration this flow wants.
  await recordEvent(tx, {
    inventoryItemId: item.id,
    orgId,
    eventType: 'stock_received',
    createdByMembershipId: membershipId,
    details: {
      quantity,
      packaging,
      inwardLineId: line.id,
      ...trace,
    },
  });

  return item.id;
};

export const createGrnRepository = (db: DbClient) => ({
  /**
   * Cut a GRN, or refuse with a reason. One transaction, and the receipt is locked first.
   *
   * The lock is what makes the over-labelling check correct rather than decorative. The rule —
   * the packages labelled against a receipt line may not exceed what the gate counted on it —
   * spans rows, so no CHECK constraint can express it. Read the existing sum and insert without
   * a lock and two concurrent GRNs each see 0 already labelled, each pass, and 500 pieces become
   * 1,000 on the shelf. Locking `inwards` (not the lines) serializes every writer for the whole
   * receipt, which is the granularity the invariant is stated at.
   */
  /**
   * Create the receipt's GRN, or refuse with a reason. One transaction, receipt locked first.
   *
   * ONE non-cancelled document per receipt. The lock is what makes that a rule rather than a hope:
   * two clients pressing create at once would otherwise both find none and both insert.
   *
   * The cartons define the count, so each affected receipt line's `received_qty` is recomputed from
   * them here. Nothing checks the total against `expected_qty` — a delivery may legitimately be
   * short or over, and that variance is the thing the document exists to record.
   */
  create: async (
    orgId: string,
    inwardId: string,
    values: { remarks: string | null; createdByMembershipId: string },
    lines: NewGrnLine[],
  ): Promise<{ grn: GrnRow; lines: GrnLineRow[] } | GrnRefusal> =>
    db.transaction(async (tx) => {
      await tx.orm
        .select({ id: inwards.id })
        .from(inwards)
        .where(and(eq(inwards.id, inwardId), eq(inwards.orgId, orgId)))
        .for('update');

      const [live] = await tx.orm
        .select({ grnNumber: grns.grnNumber, status: grns.status })
        .from(grns)
        .where(
          and(
            eq(grns.orgId, orgId),
            eq(grns.inwardId, inwardId),
            ne(grns.status, 'cancelled'),
          ),
        )
        .limit(1);

      if (live) {
        return {
          reason: 'already_has_grn',
          grnNumber: live.grnNumber,
          status: live.status,
        } as const;
      }

      const requestedIds = [...new Set(lines.map((line) => line.inwardLineId))];

      // Every carton must name a line of THIS receipt. The composite FK would catch a foreign one,
      // but as a constraint violation naming `grn_lines_inward_line_fk` — useless to a caller who
      // needs to know WHICH id was wrong.
      const receiptLines = await tx.orm
        .select({ id: inwardLines.id })
        .from(inwardLines)
        .where(
          and(
            eq(inwardLines.inwardId, inwardId),
            eq(inwardLines.orgId, orgId),
            inArray(inwardLines.id, requestedIds),
          ),
        );

      const known = new Set(receiptLines.map((row) => row.id));
      const missing = requestedIds.filter((id) => !known.has(id));
      if (missing.length) return { reason: 'lines_not_on_inward', ids: missing } as const;

      const grnNumber = await allocateGrnNumber(tx, orgId);

      const [grn] = await tx.orm
        .insert(grns)
        .values({
          orgId,
          inwardId,
          grnNumber,
          // Derived the same way a user-supplied number would be, so the two paths cannot disagree
          // about what the uniqueness is computed from.
          grnNumberKey: grnNumber.trim().toLowerCase(),
          status: 'draft',
          remarks: values.remarks,
          createdByMembershipId: values.createdByMembershipId,
        })
        .returning();

      const created = await tx.orm
        .insert(grnLines)
        .values(
          lines.map((line, index) => ({
            grnId: grn.id,
            orgId,
            inwardId,
            inwardLineId: line.inwardLineId,
            lineNo: index + 1,
            lotNumber: line.lotNumber,
            packaging: line.packaging ?? null,
            receivedQty: line.receivedQty,
            createdByMembershipId: values.createdByMembershipId,
          })),
        )
        .returning();

      await syncReceivedQty(tx, orgId, requestedIds);

      // Stock is NOT credited here. A draft is a working document — cartons get opened, counts get
      // corrected, verdicts get recorded — so moving inventory now would commit a quantity nobody
      // has committed to. `issue` does it.
      return { grn, lines: created };
    }),

  /** One GRN the org owns, with its receipt's number and vendor. */
  findById: async (orgId: string, id: string): Promise<GrnWithInward | undefined> => {
    const rows = await db.orm
      .select({
        ...getGrnColumns(),
        inwardNumber: inwards.inwardNumber,
        vendorName: inwards.vendorName,
      })
      .from(grns)
      .innerJoin(inwards, eq(inwards.id, grns.inwardId))
      .where(and(eq(grns.id, id), eq(grns.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /**
   * A document's cartons, each carrying the part identity read through its receipt line.
   *
   * An inner join, not a copy: `grn_lines` deliberately stores no MPN, so this is the only place the
   * two are put together and they cannot disagree.
   */
  findLines: async (orgId: string, grnId: string): Promise<GrnLineWithPart[]> =>
    db.orm
      .select({
        id: grnLines.id,
        grnId: grnLines.grnId,
        orgId: grnLines.orgId,
        inwardId: grnLines.inwardId,
        inwardLineId: grnLines.inwardLineId,
        lineNo: grnLines.lineNo,
        lotNumber: grnLines.lotNumber,
        packaging: grnLines.packaging,
        receivedQty: grnLines.receivedQty,
        acceptedQty: grnLines.acceptedQty,
        rejectedQty: grnLines.rejectedQty,
        createdByMembershipId: grnLines.createdByMembershipId,
        createdAt: grnLines.createdAt,
        updatedAt: grnLines.updatedAt,
        mpn: inwardLines.mpn,
        manufacturer: inwardLines.manufacturer,
        description: inwardLines.description,
      })
      .from(grnLines)
      .innerJoin(inwardLines, eq(inwardLines.id, grnLines.inwardLineId))
      .where(and(eq(grnLines.grnId, grnId), eq(grnLines.orgId, orgId)))
      .orderBy(asc(grnLines.lineNo)),

  /** One carton row, scoped by org and document. */
  findLine: async (
    orgId: string,
    grnId: string,
    lineId: string,
  ): Promise<GrnLineRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(grnLines)
      .where(
        and(
          eq(grnLines.id, lineId),
          eq(grnLines.grnId, grnId),
          eq(grnLines.orgId, orgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * Edit one carton of a DRAFT document: its lot, its quantity, its verdict.
   *
   * Draft-only, enforced in the WHERE rather than checked first, so the guard cannot be raced past
   * by an issue landing between the read and the write. Undefined means the carton is absent, of
   * another org, or on a document that is no longer a draft — the service re-reads to say which.
   *
   * Changing a quantity recomputes the receipt line's total in the same transaction: the carton is
   * the fact, the line total is arithmetic over the cartons.
   */
  updateLine: async (
    orgId: string,
    grnId: string,
    lineId: string,
    patch: {
      lotNumber?: string | null;
      packaging?: ComponentPackagingType | null;
      receivedQty?: number;
      acceptedQty?: number | null;
      rejectedQty?: number | null;
    },
  ): Promise<GrnLineRow | undefined> =>
    db.transaction(async (tx) => {
      const [draft] = await tx.orm
        .select({ id: grns.id })
        .from(grns)
        .where(and(eq(grns.id, grnId), eq(grns.orgId, orgId), eq(grns.status, 'draft')))
        .for('update');

      if (!draft) return undefined;

      const [row] = await tx.orm
        .update(grnLines)
        .set({ ...patch, updatedAt: new Date() })
        .where(
          and(
            eq(grnLines.id, lineId),
            eq(grnLines.grnId, grnId),
            eq(grnLines.orgId, orgId),
          ),
        )
        .returning();

      if (!row) return undefined;
      if (patch.receivedQty !== undefined) {
        await syncReceivedQty(tx, orgId, [row.inwardLineId]);
      }
      return row;
    }),

  /** Append a carton to a draft. Numbered from the end of the document's series. */
  addLine: async (
    orgId: string,
    grnId: string,
    values: NewGrnLine & { createdByMembershipId: string },
  ): Promise<GrnLineRow | undefined | { reason: 'line_not_on_inward' }> =>
    db.transaction(async (tx) => {
      const [draft] = await tx.orm
        .select({ id: grns.id, inwardId: grns.inwardId })
        .from(grns)
        .where(and(eq(grns.id, grnId), eq(grns.orgId, orgId), eq(grns.status, 'draft')))
        .for('update');

      if (!draft) return undefined;

      const [receiptLine] = await tx.orm
        .select({ id: inwardLines.id })
        .from(inwardLines)
        .where(
          and(
            eq(inwardLines.id, values.inwardLineId),
            eq(inwardLines.inwardId, draft.inwardId),
            eq(inwardLines.orgId, orgId),
          ),
        )
        .limit(1);

      if (!receiptLine) return { reason: 'line_not_on_inward' } as const;

      const [{ next }] = await tx.orm
        .select({ next: sql<number>`coalesce(max(${grnLines.lineNo}), 0) + 1` })
        .from(grnLines)
        .where(and(eq(grnLines.grnId, grnId), eq(grnLines.orgId, orgId)));

      const [row] = await tx.orm
        .insert(grnLines)
        .values({
          grnId,
          orgId,
          inwardId: draft.inwardId,
          inwardLineId: values.inwardLineId,
          lineNo: next,
          lotNumber: values.lotNumber,
          packaging: values.packaging ?? null,
          receivedQty: values.receivedQty,
          createdByMembershipId: values.createdByMembershipId,
        })
        .returning();

      await syncReceivedQty(tx, orgId, [values.inwardLineId]);
      return row;
    }),

  /**
   * Remove a carton from a draft.
   *
   * Its number is not reused — the remaining cartons keep theirs, so a gap appears. That is
   * deliberate: renumbering would change what "carton 3" refers to on anything already written down.
   */
  deleteLine: async (
    orgId: string,
    grnId: string,
    lineId: string,
  ): Promise<{ removed: true; remaining: number } | undefined> =>
    db.transaction(async (tx) => {
      const [draft] = await tx.orm
        .select({ id: grns.id })
        .from(grns)
        .where(and(eq(grns.id, grnId), eq(grns.orgId, orgId), eq(grns.status, 'draft')))
        .for('update');

      if (!draft) return undefined;

      const [row] = await tx.orm
        .delete(grnLines)
        .where(
          and(
            eq(grnLines.id, lineId),
            eq(grnLines.grnId, grnId),
            eq(grnLines.orgId, orgId),
          ),
        )
        .returning({ inwardLineId: grnLines.inwardLineId });

      if (!row) return undefined;
      await syncReceivedQty(tx, orgId, [row.inwardLineId]);

      const [{ remaining }] = await tx.orm
        .select({ remaining: sql<number>`count(*)::int` })
        .from(grnLines)
        .where(and(eq(grnLines.grnId, grnId), eq(grnLines.orgId, orgId)));

      return { removed: true, remaining };
    }),

  /**
   * Void a document, reversing whatever it credited.
   *
   * Works from `draft` (nothing to reverse) and from `issued` (its stock comes back out). The status
   * is in the WHERE, so exactly one caller can perform the transition — which is what stops a
   * double reversal.
   *
   * The reversal is read from the events the issue wrote, not recomputed from the cartons: it can
   * then only ever undo what was actually credited, even if a carton was edited in between.
   */
  cancel: async (
    orgId: string,
    id: string,
    reason: string,
  ): Promise<GrnRow | undefined> =>
    db.transaction(async (tx) => {
      const [grn] = await tx.orm
        .update(grns)
        .set({ status: 'cancelled', cancellationReason: reason, updatedAt: new Date() })
        .where(and(eq(grns.id, id), eq(grns.orgId, orgId), ne(grns.status, 'cancelled')))
        .returning();

      if (!grn) return undefined;

      const pkgExpr = sql<ComponentPackagingType>`coalesce(${inventoryItemEvents.details}->>'packaging', 'bulk')`;
      const credited = await tx.orm
        .select({
          inventoryItemId: inventoryItemEvents.inventoryItemId,
          packaging: pkgExpr,
          quantity: sql<number>`COALESCE(SUM((${inventoryItemEvents.details}->>'quantity')::integer), 0)`,
        })
        .from(inventoryItemEvents)
        .where(
          and(
            eq(inventoryItemEvents.orgId, orgId),
            eq(inventoryItemEvents.eventType, 'stock_received'),
            sql`${inventoryItemEvents.details}->>'grnId' = ${grn.id}`,
          ),
        )
        .groupBy(inventoryItemEvents.inventoryItemId, pkgExpr);

      for (const row of credited) {
        await tx.orm
          .update(inventoryItemPackagings)
          .set({
            stock: sql`${inventoryItemPackagings.stock} - ${row.quantity}`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(inventoryItemPackagings.inventoryItemId, row.inventoryItemId),
              eq(inventoryItemPackagings.orgId, orgId),
              eq(inventoryItemPackagings.packaging, row.packaging),
            ),
          );

        await recordEvent(tx, {
          inventoryItemId: row.inventoryItemId,
          orgId,
          eventType: 'stock_reversed',
          createdByMembershipId: grn.createdByMembershipId,
          details: {
            quantity: row.quantity,
            packaging: row.packaging,
            grnId: grn.id,
            grnNumber: grn.grnNumber,
            reason,
          },
        });
      }

      // The cartons still exist but no longer count, so every receipt line they touched is
      // recomputed — `syncReceivedQty` ignores cancelled documents.
      const touched = await tx.orm
        .select({ inwardLineId: grnLines.inwardLineId })
        .from(grnLines)
        .where(and(eq(grnLines.grnId, grn.id), eq(grnLines.orgId, orgId)));

      await syncReceivedQty(tx, orgId, [...new Set(touched.map((r) => r.inwardLineId))]);

      return grn;
    }),

  /** One page of the org's GRNs, with the count matching the same filters. */
  list: async (
    orgId: string,
    opts: {
      q?: string;
      status?: GrnStatus;
      inwardId?: string;
      createdFrom?: Date;
      createdTo?: Date;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: GrnSummaryRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;

    // Builder-built rather than raw `sql` templates: inside a template drizzle renders a Column
    // without its table qualifier, and an unqualified `"id"` inside the subquery resolves to
    // `grn_lines.id` instead of the outer GRN — a correlation that is never true, so every count
    // silently returns 0. See the same note in inward.repository.ts.
    const lineCount = sql<number>`coalesce(${db.orm
      .select({ value: sql<number>`count(*)::int` })
      .from(grnLines)
      .where(eq(grnLines.grnId, grns.id))}, 0)`;
    const receivedQtyTotal = sql<number>`coalesce(${db.orm
      .select({ value: sql<number>`sum(${grnLines.receivedQty})::int` })
      .from(grnLines)
      .where(eq(grnLines.grnId, grns.id))}, 0)`;

    const scope = and(
      eq(grns.orgId, orgId),
      opts.q ? ilike(grns.grnNumber, likePattern(opts.q)) : undefined,
      opts.status ? eq(grns.status, opts.status) : undefined,
      opts.inwardId ? eq(grns.inwardId, opts.inwardId) : undefined,
      opts.createdFrom ? gte(grns.createdAt, opts.createdFrom) : undefined,
      opts.createdTo ? lte(grns.createdAt, opts.createdTo) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          ...getGrnColumns(),
          inwardNumber: inwards.inwardNumber,
          vendorName: inwards.vendorName,
          lineCount,
          receivedQtyTotal,
        })
        .from(grns)
        .innerJoin(inwards, eq(inwards.id, grns.inwardId))
        .where(scope)
        // `id` as the tiebreaker: created_at can tie, and with offset paging a non-unique sort
        // key can skip or duplicate rows across pages.
        .orderBy(dir(grns.createdAt), dir(grns.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(grns)
        .where(scope),
    ]);

    return { rows, total };
  },

  /**
   * Move a draft to `issued` and credit its packages to stock, in one transaction.
   *
   * The status is part of the WHERE, not read and then written. That makes the transition atomic,
   * and it is also what makes the stock posting idempotent: exactly one caller can move the row out
   * of `draft`, so exactly one caller reaches the crediting below. A second attempt updates nothing
   * and returns undefined.
   *
   * `notStocked` names the packages whose quantity did not reach inventory, so the caller can say so
   * rather than leaving it silent.
   */
  issue: async (
    orgId: string,
    id: string,
  ): Promise<{ grn: GrnRow; notStocked: number[] } | undefined> =>
    db.transaction(async (tx) => {
      const [grn] = await tx.orm
        .update(grns)
        .set({ status: 'issued', updatedAt: new Date() })
        .where(and(eq(grns.id, id), eq(grns.orgId, orgId), eq(grns.status, 'draft')))
        .returning();

      if (!grn) return undefined;

      // The part identity lives on the receipt line, which is why the packages carry no copy of it.
      const packages = await tx.orm
        .select({
          lineNo: grnLines.lineNo,
          grnLineId: grnLines.id,
          lotNumber: grnLines.lotNumber,
          packaging: grnLines.packaging,
          receivedQty: grnLines.receivedQty,
          acceptedQty: grnLines.acceptedQty,
          rejectedQty: grnLines.rejectedQty,
          inwardLineId: inwardLines.id,
          mpn: inwardLines.mpn,
          manufacturer: inwardLines.manufacturer,
          componentId: inwardLines.componentId,
        })
        .from(grnLines)
        .innerJoin(inwardLines, eq(inwardLines.id, grnLines.inwardLineId))
        .where(and(eq(grnLines.grnId, grn.id), eq(grnLines.orgId, orgId)))
        .orderBy(asc(grnLines.lineNo));

      const notStocked: number[] = [];
      for (const row of packages) {
        // What posts is accepted_qty, never received_qty (docs/28 §Accepted, not received).
        // If acceptedQty is recorded, use it (even if 0). If rejectedQty was recorded alone,
        // accepted is receivedQty - rejectedQty. If uninspected (both null), default to receivedQty.
        const quantity =
          row.acceptedQty !== null
            ? row.acceptedQty
            : row.rejectedQty !== null
              ? Math.max(0, row.receivedQty - row.rejectedQty)
              : row.receivedQty;

        if (quantity <= 0) {
          continue;
        }

        const itemId = await postToStock(tx, {
          orgId,
          line: {
            id: row.inwardLineId,
            mpn: row.mpn,
            manufacturer: row.manufacturer,
            componentId: row.componentId,
          },
          packaging: row.packaging,
          quantity,
          membershipId: grn.createdByMembershipId ?? '',
          trace: {
            grnId: grn.id,
            grnNumber: grn.grnNumber,
            grnLineId: row.grnLineId,
            lotNumber: row.lotNumber,
          },
        });
        if (!itemId) notStocked.push(row.lineNo);
      }

      return { grn, notStocked };
    }),
});

/** The header columns, listed once so the detail and list selects cannot drift apart. */
const getGrnColumns = () => ({
  id: grns.id,
  orgId: grns.orgId,
  inwardId: grns.inwardId,
  grnNumber: grns.grnNumber,
  grnNumberKey: grns.grnNumberKey,
  status: grns.status,
  remarks: grns.remarks,
  cancellationReason: grns.cancellationReason,
  createdByMembershipId: grns.createdByMembershipId,
  createdAt: grns.createdAt,
  updatedAt: grns.updatedAt,
});

export type GrnRepository = ReturnType<typeof createGrnRepository>;
