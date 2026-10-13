import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { CHECK_VIOLATION, pgErrorOf } from '../../db/errors.js';
import {
  aisles,
  bins,
  grnLines,
  grns,
  materials,
  inwards,
  lots,
  stockMovements,
  stockPositions,
  stockTransactions,
  globalUoms,
  racks,
  shelves,
  zones,
} from '../../db/schema/index.js';
import type {
  BinPurpose,
  LotKind,
  QualityState,
} from '../../shared/constants/constants.js';

/**
 * Whether a write was refused because it would take a pile below zero.
 *
 * The position upsert applies the delta and the column CHECK fires in the same statement, so
 * this — not the service's own balance test after it — is what a withdrawal from an empty or
 * missing pile actually hits. Recognising it here keeps constraint names in the repository.
 */
export const isInsufficientStockError = (err: unknown): boolean => {
  const pgError = pgErrorOf(err);
  return (
    pgError?.code === CHECK_VIOLATION &&
    pgError.constraint === 'stock_positions_quantity_chk'
  );
};

/**
 * Stock data access — the only place the stock tables are touched.
 *
 * Everything here is written to be called INSIDE a transaction the service opens. The
 * repository does not open its own: a posting that wrote its legs and then failed to update a
 * position would leave the ledger and the balance disagreeing, which is the one state this
 * whole design exists to make impossible.
 */

/**
 * Who owns an arriving batch, read from the receipt that brought it.
 *
 * `ownerOrgId` is the SENDING org: on a free issue the customer shipped material they still
 * own, so the sender and the owner are the same party.
 */
export type ReceiptOwnership = {
  kind: LotKind;
  ownerOrgId: string | null;
  ownerProjectId: string | null;
};

/** What put-away needs to know about an item to decide whether a bin is legal for it. */
export type MaterialPolicy = {
  id: string;
  name: string;
  trackingMethod: 'none' | 'lot' | 'serial';
  isStockable: boolean;
  isEsdSensitive: boolean;
  minStorageTemperatureC: string | null;
  maxStorageTemperatureC: string | null;
  mslLevelId: string | null;
  baseUomCategory: string;
};

/** The placement context for one bin: the bin's own rules plus its zone's conditions. */
export type BinContext = {
  id: string;
  warehouseId: string;
  binCode: string;
  // What the bin is for. Null for an ordinary bin the org named itself.
  purpose: BinPurpose | null;
  allowsMixedItems: boolean;
  status: 'active' | 'disabled';
  zoneIsEsdProtected: boolean | null;
  zoneMinTemperatureC: string | null;
  zoneMaxTemperatureC: string | null;
  zoneMaxRelativeHumidityPercent: string | null;
};

export const createStockRepository = (db: DbClient) => ({
  /**
   * The item's policy plus the CATEGORY of its base unit, joined in one read because the
   * posting path needs both and the category is what refuses a `packaging` unit — two reels of
   * 5,000 is 10,000 pcs with packaging `reel`, never "2 reel".
   */
  findItemPolicy: async (
    orgId: string,
    materialId: string,
  ): Promise<MaterialPolicy | undefined> => {
    const rows = await db.orm
      .select({
        id: materials.id,
        name: materials.name,
        trackingMethod: materials.trackingMethod,
        isStockable: materials.isStockable,
        isEsdSensitive: materials.isEsdSensitive,
        minStorageTemperatureC: materials.minStorageTemperatureC,
        maxStorageTemperatureC: materials.maxStorageTemperatureC,
        mslLevelId: materials.mslLevelId,
        baseUomCategory: globalUoms.category,
      })
      .from(materials)
      .innerJoin(globalUoms, eq(globalUoms.id, materials.baseUomId))
      .where(and(eq(materials.orgId, orgId), eq(materials.id, materialId)))
      .limit(1);
    return rows[0];
  },

  /**
   * The bin and the conditions of the zone it sits in. LEFT join on the zone because a bin may
   * hang off any level of the grid — a marked floor square belongs to a zone directly, a slot
   * on a shelf reaches one through its rack — and a bin with no zone simply has no conditions
   * to check against.
   *
   * THE ZONE IS RESOLVED UP THE CHAIN, not read off the bin. A location stores only its direct
   * parent (the storage schema allows at most one), so a slot on a shelf has a NULL `zone_id`
   * of its own. Reading `bins.zone_id` alone made every such bin look zoneless, and "no zone"
   * is treated as "unknown, therefore allowed" — which quietly switched the ESD and temperature
   * checks off for nearly every real bin. Each level's own parent wins over the one above it.
   */
  findBinContext: async (
    orgId: string,
    binId: string,
  ): Promise<BinContext | undefined> => {
    const rows = await db.orm
      .select({
        id: bins.id,
        warehouseId: bins.warehouseId,
        binCode: bins.binCode,
        purpose: bins.purpose,
        allowsMixedItems: bins.allowsMixedItems,
        status: bins.status,
        zoneIsEsdProtected: zones.isEsdProtected,
        zoneMinTemperatureC: zones.minTemperatureC,
        zoneMaxTemperatureC: zones.maxTemperatureC,
        zoneMaxRelativeHumidityPercent: zones.maxRelativeHumidityPercent,
      })
      .from(bins)
      .leftJoin(shelves, eq(shelves.id, bins.shelfId))
      .leftJoin(racks, eq(racks.id, sql`coalesce(${bins.rackId}, ${shelves.rackId})`))
      .leftJoin(
        aisles,
        eq(
          aisles.id,
          sql`coalesce(${bins.aisleId}, ${shelves.aisleId}, ${racks.aisleId})`,
        ),
      )
      .leftJoin(
        zones,
        eq(
          zones.id,
          sql`coalesce(${bins.zoneId}, ${shelves.zoneId}, ${racks.zoneId}, ${aisles.zoneId})`,
        ),
      )
      .where(and(eq(bins.orgId, orgId), eq(bins.id, binId)))
      .limit(1);
    return rows[0];
  },

  /**
   * Which OTHER items already hold stock in this bin. Answers `bins.allows_mixed_items`, whose
   * own comment has been waiting for this: "the rule itself is enforced on put-away — the
   * database cannot see what is already in the bin from here."
   *
   * Counts only rows with a quantity: a zeroed position is kept for its ageing history and must
   * not make a bin look occupied forever.
   */
  countOtherItemsInBin: async (
    orgId: string,
    binId: string,
    materialId: string,
  ): Promise<number> => {
    const rows = await db.query<{ n: string }>(
      `SELECT count(DISTINCT material_id)::text AS n
         FROM stock_positions
        WHERE org_id = $1 AND bin_id = $2 AND material_id <> $3 AND quantity > 0`,
      [orgId, binId, materialId],
    );
    return Number(rows[0]?.n ?? 0);
  },

  findTransactionByIdempotencyKey: async (orgId: string, key: string) => {
    const rows = await db.orm
      .select({
        id: stockTransactions.id,
        transactionNo: stockTransactions.transactionNo,
      })
      .from(stockTransactions)
      .where(
        and(
          eq(stockTransactions.orgId, orgId),
          eq(stockTransactions.idempotencyKey, key),
        ),
      )
      .limit(1);
    return rows[0];
  },

  insertTransaction: async (values: typeof stockTransactions.$inferInsert) => {
    const rows = await db.orm.insert(stockTransactions).values(values).returning({
      id: stockTransactions.id,
      transactionNo: stockTransactions.transactionNo,
      createdAt: stockTransactions.postedAt,
    });
    return rows[0]!;
  },

  /**
   * Lock this position and read its balance, creating nothing.
   *
   * `FOR UPDATE` is what stops two clients issuing the last 100 and both winning: the second
   * waits here rather than reading a balance the first is about to change. A row that does not
   * exist yet cannot be locked, which is why the insert path below uses ON CONFLICT — between
   * this read and that write another transaction may create it.
   *
   * The `lot_id IS NULL` branch is written out rather than parameterized because `= NULL` is
   * never true in SQL, and an untracked item's position is exactly the row that has one.
   */
  lockPosition: async (
    orgId: string,
    materialId: string,
    binId: string,
    lotId: string | null,
    qualityState: QualityState,
  ): Promise<{ id: string; quantity: number } | undefined> => {
    const rows = await db.query<{ id: string; quantity: string }>(
      `SELECT id, quantity::text
         FROM stock_positions
        WHERE org_id = $1 AND material_id = $2 AND bin_id = $3
          AND lot_id IS NOT DISTINCT FROM $4::uuid
          AND quality_state = $5::quality_state
          FOR UPDATE`,
      [orgId, materialId, binId, lotId, qualityState],
    );
    const row = rows[0];
    return row ? { id: row.id, quantity: Number(row.quantity) } : undefined;
  },

  /**
   * One position by id, locked for the rest of the transaction, with the whole grain a leg needs
   * to land back on it.
   *
   * An adjustment reads the balance and then posts the difference, so the row has to stay put in
   * between: without the lock a put-away committed in that window would be silently undone by a
   * delta computed against the old figure.
   */
  lockPositionById: async (orgId: string, positionId: string) => {
    const rows = await db.query<{
      id: string;
      materialId: string;
      materialPackagingId: string | null;
      binId: string;
      containerId: string | null;
      lotId: string | null;
      qualityState: QualityState;
      quantity: string;
    }>(
      `SELECT id, material_id AS "materialId", material_packaging_id AS "materialPackagingId",
              bin_id AS "binId", container_id AS "containerId", lot_id AS "lotId",
              quality_state AS "qualityState", quantity::text
         FROM stock_positions
        WHERE org_id = $1 AND id = $2
          FOR UPDATE`,
      [orgId, positionId],
    );
    const row = rows[0];
    return row ? { ...row, quantity: Number(row.quantity) } : undefined;
  },

  /**
   * Apply one leg to its position, creating the row if this is the first movement into it.
   *
   * UPDATE-THEN-INSERT, not INSERT ... ON CONFLICT, and the reason is subtle enough to be worth
   * stating: Postgres evaluates CHECK constraints against the PROPOSED insertion row, before the
   * ON CONFLICT arbiter is consulted. With `CHECK (quantity >= 0)` on the column, an upsert
   * carrying a delta of -3 is rejected outright — even when the conflict path would have computed
   * 3 + (-3) = 0. A decrement is simply not expressible that way, which is exactly what an IQC
   * release does on its way out of quarantine.
   *
   * So the update runs first and the check sees the FINAL balance. The insert only fires when no
   * row exists, where a negative delta correctly fails: taking material out of a position that
   * has never held any is not a rounding error, it is a bug worth stopping.
   *
   * The insert keeps `ON CONFLICT DO NOTHING` for the race where two postings create the same
   * position at once; the caller retries against the row the winner made.
   *
   * `first_received_at` is set once and never moved, because ageing is measured from it;
   * `GREATEST` on `last_movement_at` stops a backdated correction rewinding it.
   */
  /**
   * Apply a signed delta to one position, creating it if it does not exist yet, and return the
   * position's id with its new balance.
   *
   * UPDATE-THEN-INSERT, not `INSERT ... ON CONFLICT`: Postgres evaluates CHECK constraints against
   * the PROPOSED insertion row, BEFORE the ON CONFLICT arbiter is consulted. With
   * `CHECK (quantity >= 0)` on the column, an upsert expressing a DECREMENT is rejected on the
   * proposed row (which carries the bare negative delta) even though the resolved row would be
   * perfectly legal. So the update comes first and the insert is only the not-yet-exists path.
   *
   * Returns the ID as well as the balance because `stock_movements.position_id` is NOT NULL: a leg
   * has to name the pile it landed on, and that is what the reconciliation query groups by.
   */
  upsertPosition: async (values: {
    orgId: string;
    materialId: string;
    materialPackagingId: string | null;
    binId: string;
    warehouseId: string;
    containerId: string | null;
    lotId: string | null;
    qualityState: QualityState;
    delta: number;
    at: Date;
  }): Promise<{ id: string; quantity: number }> => {
    // Two parameter lists, because the UPDATE does not name warehouse_id and Postgres cannot
    // infer the type of a parameter no statement references.
    const key = [
      values.orgId,
      values.materialId,
      values.materialPackagingId,
      values.binId,
      values.containerId,
      values.lotId,
      values.qualityState,
      values.delta,
      values.at,
    ];
    // `IS NOT DISTINCT FROM` rather than `=` on every nullable grain column: an untracked item's
    // position has a NULL lot and no container, and `= NULL` is never true — the same reason the
    // grain's unique constraint is NULLS NOT DISTINCT.
    const applyDelta = `UPDATE stock_positions
          SET quantity         = quantity + $8,
              last_movement_at = GREATEST(last_movement_at, $9),
              updated_at       = $9
        WHERE org_id = $1 AND material_id = $2
          AND material_packaging_id IS NOT DISTINCT FROM $3::uuid
          AND bin_id = $4
          AND container_id IS NOT DISTINCT FROM $5::uuid
          AND lot_id IS NOT DISTINCT FROM $6::uuid
          AND quality_state = $7::quality_state
        RETURNING id, quantity::text`;

    const updated = await db.query<{ id: string; quantity: string }>(applyDelta, key);
    if (updated[0]) return { id: updated[0].id, quantity: Number(updated[0].quantity) };

    const inserted = await db.query<{ id: string; quantity: string }>(
      `INSERT INTO stock_positions
         (org_id, material_id, material_packaging_id, bin_id, warehouse_id, container_id,
          lot_id, quality_state, quantity, first_received_at, last_movement_at,
          created_at, updated_at)
       VALUES ($1, $2, $3::uuid, $4, $5, $6::uuid, $7::uuid, $8::quality_state, $9, $10, $10,
               $10, $10)
       ON CONFLICT (org_id, material_id, material_packaging_id, bin_id, container_id, lot_id,
                    quality_state) DO NOTHING
       RETURNING id, quantity::text`,
      [
        values.orgId,
        values.materialId,
        values.materialPackagingId,
        values.binId,
        values.warehouseId,
        values.containerId,
        values.lotId,
        values.qualityState,
        values.delta,
        values.at,
      ],
    );
    if (inserted[0])
      return { id: inserted[0].id, quantity: Number(inserted[0].quantity) };

    // The race above: somebody else created the row between the update and the insert. Apply the
    // delta to what they made rather than failing a posting that is perfectly legal.
    const retried = await db.query<{ id: string; quantity: string }>(applyDelta, key);
    const row = retried[0]!;
    return { id: row.id, quantity: Number(row.quantity) };
  },

  insertMovements: async (values: (typeof stockMovements.$inferInsert)[]) => {
    if (values.length === 0) return;
    await db.orm.insert(stockMovements).values(values);
  },

  findLotById: async (orgId: string, lotId: string) => {
    const rows = await db.orm
      .select({ id: lots.id, materialId: lots.materialId, status: lots.status })
      .from(lots)
      .where(and(eq(lots.orgId, orgId), eq(lots.id, lotId)))
      .limit(1);
    return rows[0];
  },

  /**
   * Looked up on `lot_code_key`, not on the raw code, so a batch keyed as `ABC-1` by one clerk and
   * `abc-1 ` by the next resolves to ONE lot. That is the whole point of storing the normalised
   * copy, and matching the raw code here would quietly undo it.
   */
  /**
   * Point a lot at the inspection that judges it, or (null) at none.
   *
   * Cancelling a GRN removes its unstarted IQC task, and `lots.iqc_task_id` restricts that delete,
   * so the cancelled receipt's lot is detached first. A later GRN of the same batch re-attaches it
   * to ITS task, so the lot is found through the inspection that actually judged it.
   */
  setLotTask: async (orgId: string, lotId: string, iqcTaskId: string | null) => {
    await db.orm
      .update(lots)
      .set({ iqcTaskId })
      .where(and(eq(lots.id, lotId), eq(lots.orgId, orgId)));
  },

  /** Detach every lot from an inspection that is about to be removed. */
  detachLotsFromTask: async (orgId: string, iqcTaskId: string) => {
    await db.orm
      .update(lots)
      .set({ iqcTaskId: null })
      .where(and(eq(lots.iqcTaskId, iqcTaskId), eq(lots.orgId, orgId)));
  },

  findLotByCode: async (orgId: string, materialId: string, lotCode: string) => {
    const rows = await db.orm
      .select({ id: lots.id, iqcTaskId: lots.iqcTaskId })
      .from(lots)
      .where(
        and(
          eq(lots.orgId, orgId),
          eq(lots.materialId, materialId),
          eq(lots.lotCodeKey, lotCode.trim().toLowerCase()),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * OWNERSHIP OF AN ARRIVING BATCH, derived from the receipt rather than re-keyed at the bench.
   *
   * `inwards.kind` is already the authority on whether goods were purchased or free-issued, and
   * `inwards_free_issue_has_project` already guarantees a free issue names its project. Reading
   * it here means the lot cannot disagree with the receipt that created it — which is the same
   * reason the lot's CHECK mirrors the inward's.
   */
  findReceiptOwnership: async (
    orgId: string,
    grnLineId: string,
  ): Promise<ReceiptOwnership | undefined> => {
    const rows = await db.orm
      .select({
        kind: inwards.kind,
        ownerOrgId: inwards.vendorOrgId,
        ownerProjectId: inwards.projectId,
      })
      .from(grnLines)
      .innerJoin(grns, eq(grns.id, grnLines.grnId))
      .innerJoin(inwards, eq(inwards.id, grns.inwardId))
      .where(and(eq(grnLines.id, grnLineId), eq(grnLines.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  insertLot: async (values: typeof lots.$inferInsert) => {
    const rows = await db.orm
      .insert(lots)
      .values(values)
      .onConflictDoUpdate({
        // Must name the columns `uq_lots_material_code` is declared on, which is the KEY.
        target: [lots.orgId, lots.materialId, lots.lotCodeKey],
        set: { updatedAt: new Date() },
      })
      .returning({ id: lots.id });
    return rows[0]!;
  },

  /**
   * The system bin a warehouse receives into. Created with the warehouse precisely so that a
   * stockroom with no shelving can still accept a delivery on day one — `stock_positions.bin_id`
   * is NOT NULL, so "somewhere in the building" is not a place a quantity can be.
   */
  /**
   * Every ACTIVE bin in a warehouse marked for a purpose, the system's own first.
   *
   * `findSystemBin` answers "where does this go by default"; this answers "what are the
   * choices". A site with one scrap cage wants the first; a site with a cage per line has to be
   * asked, and cannot be unless the options can be listed.
   */
  listBinsForPurpose: async (orgId: string, warehouseId: string, purpose: string) =>
    db.query<{ id: string; binCode: string; name: string; isSystemDefault: boolean }>(
      `SELECT id, bin_code AS "binCode", name, is_system_default AS "isSystemDefault"
         FROM bins
        WHERE org_id = $1 AND warehouse_id = $2 AND purpose = $3::bin_purpose
          AND status = 'active'
        ORDER BY is_system_default DESC, bin_code`,
      [orgId, warehouseId, purpose],
    ),

  findSystemBin: async (orgId: string, warehouseId: string, purpose: string) => {
    const rows = await db.query<{ id: string }>(
      `SELECT id FROM bins
        WHERE org_id = $1 AND warehouse_id = $2 AND purpose = $3::bin_purpose
          AND is_system_default = true AND status = 'active'
        LIMIT 1`,
      [orgId, warehouseId, purpose],
    );
    return rows[0];
  },

  /**
   * Every leg posted against a set of source documents, newest first.
   *
   * This is what a reversal reads. It replaces casting `details->>'quantity'` out of a narrative
   * log — a replay that could not tell a credit from a manual correction, and so reversed a
   * corrected balance with a number that had never been the delta.
   */
  listMovementsForSources: async (
    orgId: string,
    sourceKind: string,
    sourceIds: string[],
  ) => {
    if (sourceIds.length === 0) return [];
    return db.query<{
      material_id: string;
      bin_id: string;
      lot_id: string | null;
      quality_state: QualityState;
      quantity: string;
    }>(
      `SELECT m.material_id, m.bin_id, m.lot_id, m.quality_state, m.quantity::text
         FROM stock_movements m
         JOIN stock_transactions t ON t.id = m.transaction_id AND t.org_id = m.org_id
        WHERE m.org_id = $1
          AND t.source_type = $2::stock_source_kind
          AND t.source_id = ANY($3::uuid[])
          -- The KIND, not reason: reason is free text and NULL on almost every row, and
          -- NULL <> 'x' is not true, so filtering on it dropped every leg and a cancellation
          -- reversed nothing.
          AND t.kind <> 'grn_cancel_reversal'
        ORDER BY m.created_at ASC`,
      [orgId, sourceKind, sourceIds],
    );
  },

  /** On-hand for one item across every bin, lot and quality state. */
  sumOnHand: async (orgId: string, materialId: string): Promise<number> => {
    const rows = await db.query<{ total: string }>(
      `SELECT COALESCE(SUM(quantity), 0)::text AS total
         FROM stock_positions WHERE org_id = $1 AND material_id = $2`,
      [orgId, materialId],
    );
    return Number(rows[0]?.total ?? 0);
  },

  /**
   * On-hand per item for a set of items, so a list view does not issue one query per row.
   * Returns only items that have a position; the caller defaults the rest to zero.
   */
  sumOnHandForItems: async (
    orgId: string,
    itemIds: string[],
  ): Promise<Map<string, number>> => {
    if (itemIds.length === 0) return new Map();
    const rows = await db.query<{ material_id: string; total: string }>(
      `SELECT material_id, COALESCE(SUM(quantity), 0)::text AS total
         FROM stock_positions
        WHERE org_id = $1 AND material_id = ANY($2::uuid[])
        GROUP BY material_id`,
      [orgId, itemIds],
    );
    return new Map(rows.map((r) => [r.material_id, Number(r.total)]));
  },

  /**
   * What is sitting in a receiving bin waiting to be put away — the operator's worklist.
   *
   * Scoped to bins whose `purpose` is `receiving`, because that is where a GRN posts and an IQC
   * release leaves material. A position with nothing in it is excluded: a zeroed row is kept for
   * its ageing history and must not keep appearing on a worklist as something to do.
   *
   * Joins out to the item, the lot and the bin so the screen can be rendered from one read —
   * an operator deciding where to put a reel needs its name, its lot and its expiry, not ids.
   */
  listPendingPutaway: async (
    orgId: string,
    opts: { warehouseId?: string; iqcTaskId?: string },
  ) =>
    db.orm
      .select({
        positionId: stockPositions.id,
        materialId: stockPositions.materialId,
        itemName: materials.name,
        materialCode: materials.materialCode,
        mpn: sql<string | null>`${materials.specs}->>'mpn'`,
        baseUomId: materials.baseUomId,
        trackingMethod: materials.trackingMethod,
        binId: stockPositions.binId,
        binCode: bins.binCode,
        warehouseId: stockPositions.warehouseId,
        lotId: stockPositions.lotId,
        lotCode: lots.lotCode,
        expiresAt: lots.expiryDate,
        // Ownership rides along with the lot, so a screen can mark customer material without a
        // second round trip. NULL where the position has no lot, which can only be an item whose
        // tracking_method is `none` — and such stock is ours by definition.
        lotKind: lots.kind,
        ownerOrgId: lots.ownerOrgId,
        ownerProjectId: lots.ownerProjectId,
        qualityState: stockPositions.qualityState,
        quantity: stockPositions.quantity,
        firstReceivedAt: stockPositions.firstReceivedAt,
      })
      .from(stockPositions)
      .innerJoin(materials, eq(materials.id, stockPositions.materialId))
      .innerJoin(bins, eq(bins.id, stockPositions.binId))
      .leftJoin(lots, eq(lots.id, stockPositions.lotId))
      .where(
        and(
          eq(stockPositions.orgId, orgId),
          eq(bins.purpose, 'receiving'),
          // Only what has been released. Quarantine stock sits in the same receiving bin from the
          // moment its GRN is issued, and offering it here invited a put-away that the posting
          // then refused, because a put-away moves `available` stock only.
          eq(stockPositions.qualityState, 'available'),
          sql`${stockPositions.quantity} > 0`,
          opts.warehouseId ? eq(stockPositions.warehouseId, opts.warehouseId) : undefined,
          // Everything ONE inspection released and nobody has shelved yet. The IQC screen has a
          // task id and nothing else, so it asks with that rather than resolving the lot first.
          opts.iqcTaskId ? eq(lots.iqcTaskId, opts.iqcTaskId) : undefined,
        ),
      )
      .orderBy(stockPositions.firstReceivedAt),

  /**
   * The ledger for one part, a page of POSTINGS at a time, newest first. Each row is one signed
   * movement, joined to the transaction that posted it so the screen can show the number and the
   * reason.
   *
   * PAGED BY TRANSACTION, NOT BY LEG. A move or an IQC decision is two legs; a limit on legs cut
   * such a posting in half at a page edge, so one page showed its "out of" and the next its
   * "into". The page is chosen as a set of transactions first, then every leg of each is read.
   */
  listMovements: async (
    orgId: string,
    materialId: string,
    opts: { limit: number; offset: number },
  ) => {
    const scope = and(
      eq(stockMovements.orgId, orgId),
      eq(stockMovements.materialId, materialId),
    );
    const [page, [{ total }]] = await Promise.all([
      db.orm
        .selectDistinct({
          id: stockTransactions.id,
          postedAt: stockTransactions.postedAt,
          transactionNo: stockTransactions.transactionNo,
        })
        .from(stockMovements)
        .innerJoin(
          stockTransactions,
          eq(stockTransactions.id, stockMovements.transactionId),
        )
        .where(scope)
        /*
         * The transaction NUMBER breaks ties, not its uuid. Several postings routinely share a
         * `posted_at` to the microsecond, and a uuid tiebreak ordered them at random - so a
         * history read top to bottom jumped between postings made seconds apart. The number is
         * allocated in order, so sorting on it is chronological.
         */
        .orderBy(desc(stockTransactions.postedAt), desc(stockTransactions.transactionNo))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({
          total: sql<number>`count(DISTINCT ${stockMovements.transactionId})::int`,
        })
        .from(stockMovements)
        .where(scope),
    ]);
    if (page.length === 0) return { rows: [], total };

    const rows = await db.orm
      .select({
        id: stockMovements.id,
        transactionId: stockMovements.transactionId,
        transactionNo: stockTransactions.transactionNo,
        kind: stockTransactions.kind,
        note: stockTransactions.note,
        binCode: bins.binCode,
        binPurpose: bins.purpose,
        lotCode: lots.lotCode,
        qualityState: stockMovements.qualityState,
        quantity: stockMovements.quantity,
        balanceAfter: stockMovements.balanceAfter,
        createdAt: stockMovements.createdAt,
      })
      .from(stockMovements)
      .innerJoin(
        stockTransactions,
        eq(stockTransactions.id, stockMovements.transactionId),
      )
      .innerJoin(bins, eq(bins.id, stockMovements.binId))
      .leftJoin(lots, eq(lots.id, stockMovements.lotId))
      .where(
        and(
          scope,
          inArray(
            stockMovements.transactionId,
            page.map((transaction) => transaction.id),
          ),
        ),
      )
      // Same order as the page, with a posting's legs together: out of a position before into
      // one, so a move reads from -> to.
      .orderBy(
        desc(stockTransactions.postedAt),
        desc(stockTransactions.transactionNo),
        asc(stockMovements.quantity),
        asc(stockMovements.id),
      );
    return { rows, total };
  },

  /**
   * Positions, filtered. Every filter is optional and they combine; with none, this is the whole
   * of what the org holds.
   *
   * `includeEmpty` exists because the two readers want opposite things: a picking screen wants
   * only rows with material, while a reconciliation wants to see a bin that has just gone to
   * zero — and silently dropping it would make the row look deleted rather than emptied.
   */
  listPositions: async (
    orgId: string,
    opts: {
      materialId?: string;
      binId?: string;
      warehouseId?: string;
      lotId?: string;
      qualityState?: QualityState;
      includeEmpty?: boolean;
      /**
       * Everything that came from ONE inspection, via the lot it produced.
       *
       * `stock_lots.iqc_task_id` is what makes this answerable without the caller knowing the
       * item or the lot: the IQC screen has a task id and nothing else, and asking it to resolve
       * a lot first would be asking it to reimplement a join it cannot see.
       */
      iqcTaskId?: string;
      /**
       * Ownership. `free_issue` is THE FREE-ISSUE REGISTER — what customer material we are
       * holding and for whose project — which is the read a reconciliation at project close is
       * built on, and the one an auditor asks for.
       *
       * Filtered on the LOT, so it also excludes lot-less positions when set: stock with no lot
       * is ours by definition, so it can never be a free issue.
       */
      lotKind?: LotKind;
    },
  ) =>
    db.orm
      .select({
        id: stockPositions.id,
        materialId: stockPositions.materialId,
        itemName: materials.name,
        materialCode: materials.materialCode,
        binId: stockPositions.binId,
        binCode: bins.binCode,
        warehouseId: stockPositions.warehouseId,
        lotId: stockPositions.lotId,
        lotCode: lots.lotCode,
        expiresAt: lots.expiryDate,
        // Ownership rides along with the lot, so a screen can mark customer material without a
        // second round trip. NULL where the position has no lot, which can only be an item whose
        // tracking_method is `none` — and such stock is ours by definition.
        lotKind: lots.kind,
        ownerOrgId: lots.ownerOrgId,
        ownerProjectId: lots.ownerProjectId,
        qualityState: stockPositions.qualityState,
        quantity: stockPositions.quantity,
        firstReceivedAt: stockPositions.firstReceivedAt,
        lastMovementAt: stockPositions.lastMovementAt,
      })
      .from(stockPositions)
      .innerJoin(materials, eq(materials.id, stockPositions.materialId))
      .innerJoin(bins, eq(bins.id, stockPositions.binId))
      .leftJoin(lots, eq(lots.id, stockPositions.lotId))
      .where(
        and(
          eq(stockPositions.orgId, orgId),
          opts.materialId ? eq(stockPositions.materialId, opts.materialId) : undefined,
          opts.binId ? eq(stockPositions.binId, opts.binId) : undefined,
          opts.warehouseId ? eq(stockPositions.warehouseId, opts.warehouseId) : undefined,
          opts.lotId ? eq(stockPositions.lotId, opts.lotId) : undefined,
          opts.qualityState
            ? eq(stockPositions.qualityState, opts.qualityState)
            : undefined,
          opts.iqcTaskId ? eq(lots.iqcTaskId, opts.iqcTaskId) : undefined,
          opts.lotKind ? eq(lots.kind, opts.lotKind) : undefined,
          opts.includeEmpty ? undefined : sql`${stockPositions.quantity} > 0`,
        ),
      )
      .orderBy(materials.materialCode, bins.binCode),

  /** Whether this item has EVER moved — the guard that freezes `tracking_method`. */
  hasAnyMovement: async (orgId: string, materialId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ one: sql<number>`1` })
      .from(stockMovements)
      .where(
        and(eq(stockMovements.orgId, orgId), eq(stockMovements.materialId, materialId)),
      )
      .limit(1);
    return rows.length > 0;
  },

  /** Positions for one item, for the detail view's "where is it" panel. */
  listPositionsForItem: async (orgId: string, materialId: string) =>
    db.orm
      .select({
        id: stockPositions.id,
        binId: stockPositions.binId,
        binCode: bins.binCode,
        warehouseId: stockPositions.warehouseId,
        lotId: stockPositions.lotId,
        qualityState: stockPositions.qualityState,
        quantity: stockPositions.quantity,
      })
      .from(stockPositions)
      .innerJoin(bins, eq(bins.id, stockPositions.binId))
      .where(
        and(
          eq(stockPositions.orgId, orgId),
          eq(stockPositions.materialId, materialId),
          sql`${stockPositions.quantity} > 0`,
        ),
      ),

  /** Lots of one item that still have stock, ordered for FEFO. */
  listOpenLots: async (orgId: string, materialId: string) =>
    db.orm
      .select({
        id: lots.id,
        lotCode: lots.lotCode,
        expiresAt: lots.expiryDate,
        // Ownership rides along with the lot, so a screen can mark customer material without a
        // second round trip. NULL where the position has no lot, which can only be an item whose
        // tracking_method is `none` — and such stock is ours by definition.
        lotKind: lots.kind,
        ownerOrgId: lots.ownerOrgId,
        ownerProjectId: lots.ownerProjectId,
        status: lots.status,
      })
      .from(lots)
      .where(
        and(
          eq(lots.orgId, orgId),
          eq(lots.materialId, materialId),
          eq(lots.status, 'active'),
        ),
      )
      .orderBy(sql`${lots.expiryDate} ASC NULLS LAST`),

  /** Positions with no lot, used by the untracked-item paths. */
  countLotlessPositions: async (orgId: string, materialId: string): Promise<number> => {
    const rows = await db.orm
      .select({ one: sql<number>`1` })
      .from(stockPositions)
      .where(
        and(
          eq(stockPositions.orgId, orgId),
          eq(stockPositions.materialId, materialId),
          isNull(stockPositions.lotId),
        ),
      );
    return rows.length;
  },

  /**
   * What each item holds, split by whether it can SHIP. The one read that answers "how much of
   * this could leave the building today", for demand and shortage.
   *
   *   usable      quality-cleared, in date, unblocked, less what is already reserved
   *   reserved    that same stock's promised part
   *   quarantine  received, waiting on IQC
   *   onHold      on hold or rejected, plus cleared stock in a blocked lot
   *   expired     cleared stock whose lot has expired
   *
   * Only the org's OWN material: free-issue lots belong to a customer and are held, not owned.
   * A lot is expired when the sweep marked it so OR its date has passed and the sweep has not run
   * yet. The lot join is LEFT: an untracked item has no lot and nothing expires.
   */
  sumShippableByMaterial: async (
    orgId: string,
    materialIds: string[],
  ): Promise<ShippableStockRow[]> => {
    if (materialIds.length === 0) return [];
    const expired = `(lot.status::text = 'expired'
                      OR (lot.expiry_date IS NOT NULL AND lot.expiry_date < current_date))`;
    const blocked = `(lot.status::text = 'blocked')`;
    return db.query<ShippableStockRow>(
      `SELECT sp.material_id AS "materialId",
              coalesce(sum(sp.quantity - sp.reserved_quantity) FILTER (
                WHERE sp.quality_state = 'available' AND NOT ${expired} AND NOT ${blocked}
              ), 0)::int AS "usable",
              coalesce(sum(sp.reserved_quantity) FILTER (
                WHERE sp.quality_state = 'available' AND NOT ${expired} AND NOT ${blocked}
              ), 0)::int AS "reserved",
              coalesce(sum(sp.quantity) FILTER (
                WHERE sp.quality_state = 'quarantine'
              ), 0)::int AS "quarantine",
              coalesce(sum(sp.quantity) FILTER (
                WHERE sp.quality_state IN ('on_hold', 'rejected')
                   OR (sp.quality_state = 'available' AND ${blocked} AND NOT ${expired})
              ), 0)::int AS "onHold",
              coalesce(sum(sp.quantity) FILTER (
                WHERE sp.quality_state = 'available' AND ${expired}
              ), 0)::int AS "expired"
         FROM stock_positions sp
         LEFT JOIN lots lot ON lot.id = sp.lot_id
        WHERE sp.org_id = $1
          AND sp.material_id = ANY($2::uuid[])
          AND sp.quantity > 0
          AND coalesce(lot.kind::text, 'purchase') <> 'free_issue'
        GROUP BY sp.material_id`,
      [orgId, materialIds],
    );
  },
});

/** One item's stock by whether it can ship. See `sumShippableByMaterial`. */
export type ShippableStockRow = {
  materialId: string;
  usable: number;
  reserved: number;
  quarantine: number;
  onHold: number;
  expired: number;
};

export type StockRepository = ReturnType<typeof createStockRepository>;
