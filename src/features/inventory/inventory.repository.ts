import { and, asc, desc, eq, getTableColumns, ilike, isNull, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import {
  bins,
  components,
  globalMslLevels,
  materialCategories,
  materialPackagings,
  materials,
  memberships,
  globalUoms,
  lots,
  stockMovements,
  stockPositions,
  stockReservations,
  users,
  type MaterialCategoryRow,
} from '../../db/schema/index.js';
import {
  MATERIAL_CODE_FAMILIES,
  type MaterialItemType,
} from '../../shared/constants/constants.js';
import { allocateMaterialCode } from '../org-codes/org-code.repository.js';

/** Inventory data access — the only place this feature touches the DB. */
export type MaterialRow = typeof materials.$inferSelect;
export type MaterialPackagingRow = typeof materialPackagings.$inferSelect;

/** A form plus the master's own name for it, which is what a screen prints. */
export type MaterialPackagingWithName = MaterialPackagingRow & {
  packagingName: string | null;
};

/**
 * An item row with its creator's name resolved through membership -> user. Every read
 * that becomes a response carries it, because the API reports the creator as
 * `{ id, name }` — an id alone would make the client fetch a member just to render a row.
 * Null when the membership has been removed (the FK is set-null), which is why the join
 * is LEFT and the name is nullable independently of the id.
 */
export type InventoryItemWithCreator = MaterialRow & {
  createdByName: string | null;
};

/**
 * The detail read: the creator, plus the two masters the full record prints by name — the base
 * unit (always present; the FK is NOT NULL) and the MSL level (optional, so its fields are null
 * together when the item has none).
 */
export type InventoryItemDetailRow = InventoryItemWithCreator & {
  baseUomCode: string;
  baseUomName: string;
  baseUomSymbol: string;
  mslCode: string | null;
  mslName: string | null;
  mslFloorLife: string | null;
};

/**
 * A LIST row: the identity fields the list renders, plus the two roll-ups computed in SQL.
 *
 * Narrowed with `Pick` rather than being the whole row, because the item now carries sixteen
 * policy and classification columns that the list neither shows nor needs. Spreading the full
 * row type would have made every new column a silent requirement on a query that has no use for
 * it, and the compiler would have asked for it without anyone gaining anything.
 */
export type MaterialIdentityRow = Pick<
  InventoryItemWithCreator,
  | 'id'
  | 'orgId'
  | 'componentId'
  | 'manufacturer'
  | 'materialCode'
  | 'materialCodeKey'
  | 'itemType'
  | 'specs'
  | 'description'
  | 'name'
  | 'revision'
  | 'createdByMembershipId'
  | 'createdByName'
  | 'createdAt'
  | 'updatedAt'
>;

export type InventoryItemSummaryRow = MaterialIdentityRow & {
  totalStock: number;
  usableStock: number;
  reservedStock: number;
  packagingCount: number;
  /** Bin codes that currently hold a quantity, comma-separated. Empty when nothing is on hand. */
  stockLocations: string;
};

/**
 * What the service supplies to create a part. The internal part number is NOT among them
 * — it is allocated from the org's counter inside the create transaction (see `create`),
 * so there is no way for a caller to supply or collide with one.
 */
export type NewInventoryItem = Omit<
  typeof materials.$inferInsert,
  'id' | 'createdAt' | 'updatedAt' | 'materialCode' | 'materialCodeKey'
>;

/** A catalogue part as inventory reads it: enough to link, file and preview a part. */
export type CatalogueEntry = {
  id: string;
  mpn: string;
  manufacturer: string;
  description: string | null;
  datasheetUrl: string | null;
  // The distributor's product photo, when it gave one.
  imageUrl: string | null;
  lifecycleStatus: string | null;
  category: string | null;
  distributorCategoryId: string | null;
};

/**
 * The only item fields an edit may touch.
 *
 * The MPN is absent by TYPE, not merely rejected by Zod: the request schema is one boundary,
 * and a repository that would happily accept `{ mpn }` leaves the guarantee resting on nobody
 * calling it that way — it is what the catalog link and the automatic-receipt match resolve
 * from. The material code is here for ONE move only: the service rewrites its family segment
 * when a component's category is corrected (`EL-Oth-0000012` -> `EL-Dio-0000012`). It is never
 * taken from the request, and its number never changes.
 */
export type InventoryItemEdit = Partial<
  Pick<
    typeof materials.$inferInsert,
    | 'manufacturer'
    | 'description'
    | 'name'
    | 'revision'
    | 'trackingMethod'
    | 'shelfLifeApplicable'
    | 'shelfLifeDays'
    | 'minRemainingShelfLifeDays'
    | 'mslLevelId'
    | 'rohsStatus'
    | 'hsnCode'
    | 'minStorageTemperatureC'
    | 'maxStorageTemperatureC'
    | 'inspectionRequired'
    | 'isEsdSensitive'
    | 'isStockable'
    | 'specs'
    | 'materialCode'
    | 'materialCodeKey'
  >
>;

/** What the service supplies for one packaging form; the item link is added here. */
export type NewPackaging = Omit<
  typeof materialPackagings.$inferInsert,
  'id' | 'materialId' | 'orgId' | 'createdAt' | 'updatedAt'
>;

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/** Which of the feature's uniqueness rules a write collided on. */
export type InventoryConflict = 'mpn' | 'materialCode' | 'packaging';

/**
 * Name WHICH identity a unique violation collided on, or undefined for any other error.
 *
 * The keys are per-org and mean different things to a caller — one who sent a duplicate
 * internal part number needs a different answer from one who already stocks that MPN — so
 * the constraint name is read rather than collapsing them into one opaque conflict.
 * Reading it belongs here, with the rest of the schema knowledge; deciding what the
 * caller is told about it is the service's job (see `withConflict` there).
 *
 * The error is unwrapped through `pgErrorOf` rather than read directly: what a failed
 * write throws is Drizzle's wrapper, whose own shape carries neither field.
 */
export const inventoryConflictOf = (err: unknown): InventoryConflict | undefined => {
  const pgError = pgErrorOf(err);
  if (pgError?.code !== UNIQUE_VIOLATION) return undefined;

  switch (pgError.constraint) {
    case 'uq_materials_org_spec_mpn':
      return 'mpn';
    // Unreachable in normal operation — internal part numbers are server-allocated from a
    // counter that only moves forward, and no endpoint accepts one. Kept as the backstop
    // for the case that WOULD produce a collision: a counter rolled back with a restore,
    // handing out a number an existing part already holds. Better a named 409 than a 500.
    case 'uq_inventory_items_org_internal_pn':
      return 'materialCode';
    case 'uq_inventory_packagings_item_packaging':
      return 'packaging';
    default:
      return undefined;
  }
};

/**
 * Allocate the org's next material code — `EL-Res-0000001`, `EL-PCB-0000002`.
 *
 * A component prints its category, a board or an enclosure its type; the number comes from one
 * counter per org (see `allocateMaterialCode`). Issued in the same transaction as the insert, so
 * a rollback releases it.
 */
export const allocateInternalPartNumber = async (
  tx: DbClient,
  orgId: string,
  itemType: MaterialItemType,
  // A material category code — shared or the org's own, already validated by the caller.
  category: string | undefined,
): Promise<string> =>
  allocateMaterialCode(
    tx,
    orgId,
    itemType === 'component' ? (category ?? 'Oth') : MATERIAL_CODE_FAMILIES[itemType],
  );

export const createInventoryRepository = (db: DbClient) => ({
  /**
   * A material category this org may file a part under — a shared default or its own — by code,
   * ignoring case. The stored code is returned as the category spells it, so `res` is kept as
   * `Res` and the part code prints one spelling.
   */
  findCategoryForOrg: async (
    orgId: string,
    code: string,
  ): Promise<
    Pick<MaterialCategoryRow, 'code' | 'name' | 'itemType' | 'status'> | undefined
  > => {
    const rows = await db.orm
      .select({
        code: materialCategories.code,
        name: materialCategories.name,
        itemType: materialCategories.itemType,
        status: materialCategories.status,
      })
      .from(materialCategories)
      .where(
        and(
          or(isNull(materialCategories.orgId), eq(materialCategories.orgId, orgId)),
          eq(sql`lower(${materialCategories.code})`, code.toLowerCase()),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** The catalog entry for a normalized MPN, if the global catalog knows the part: its id, to
   *  link a new inventory row so it inherits datasheet/classification/HSN; its categories, from
   *  which the part is filed; and what an MPN preview shows before the part is saved. */
  findCatalogueComponentByMpnKey: async (
    mpnKey: string,
  ): Promise<CatalogueEntry | undefined> => {
    const rows = await db.orm
      .select({
        id: components.id,
        mpn: components.mpn,
        manufacturer: components.manufacturer,
        description: components.description,
        datasheetUrl: components.datasheetUrl,
        imageUrl: components.imageUrl,
        lifecycleStatus: components.lifecycleStatus,
        category: components.category,
        distributorCategoryId: components.distributorCategoryId,
      })
      .from(components)
      .where(eq(components.mpnKey, mpnKey))
      .limit(1);
    return rows[0];
  },

  /**
   * Components with an MPN that the catalogue backfill can still improve: not linked to a
   * catalogue part, or filed under `Oth`. Across every org unless one is named — this serves the
   * platform backfill script, never a request.
   */
  listCatalogueBackfillCandidates: async (
    orgId?: string,
  ): Promise<
    Array<{
      id: string;
      orgId: string;
      materialCode: string;
      componentId: string | null;
      mpn: string;
      category: string | null;
    }>
  > => {
    const mpn = sql<string>`${materials.specs}->>'mpn'`;
    const category = sql<string | null>`${materials.specs}->>'category'`;
    return db.orm
      .select({
        id: materials.id,
        orgId: materials.orgId,
        materialCode: materials.materialCode,
        componentId: materials.componentId,
        mpn,
        category,
      })
      .from(materials)
      .where(
        and(
          eq(materials.itemType, 'component'),
          sql`nullif(btrim(${mpn}), '') IS NOT NULL`,
          or(isNull(materials.componentId), sql`${category} = 'Oth'`),
          orgId ? eq(materials.orgId, orgId) : undefined,
        ),
      )
      .orderBy(asc(materials.orgId), asc(materials.materialCode));
  },

  /** The org's part with this MPN, if it has one: a second would be refused on create. */
  findItemByMpnKey: async (
    orgId: string,
    mpnKey: string,
  ): Promise<{ id: string; materialCode: string; name: string } | undefined> => {
    // `lower()` to match the unique index the create would be refused by.
    const rows = await db.orm
      .select({
        id: materials.id,
        materialCode: materials.materialCode,
        name: materials.name,
      })
      .from(materials)
      .where(
        and(
          eq(materials.orgId, orgId),
          eq(materials.itemType, 'component'),
          sql`lower(${materials.specs}->>'mpn') = ${mpnKey}`,
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** Link a part to its catalogue entry. Only an unlinked part: an existing link is kept. */
  linkComponent: async (
    orgId: string,
    id: string,
    componentId: string,
  ): Promise<boolean> => {
    const rows = await db.orm
      .update(materials)
      .set({ componentId, updatedAt: new Date() })
      .where(
        and(
          eq(materials.id, id),
          eq(materials.orgId, orgId),
          isNull(materials.componentId),
        ),
      )
      .returning({ id: materials.id });
    return rows.length > 0;
  },

  /**
   * Create a part and its initial packaging forms, in one transaction. All of it lands or
   * none does — an item whose forms failed halfway would report a stock total that was
   * never true, and the internal part number allocated below would be spent on a part
   * that doesn't exist.
   */
  create: async (
    values: NewInventoryItem,
    packagings: NewPackaging[],
  ): Promise<{ item: MaterialRow; packagings: MaterialPackagingRow[] }> =>
    db.transaction(async (tx) => {
      const materialCode = await allocateInternalPartNumber(
        tx,
        values.orgId,
        values.itemType,
        (values.specs as { category?: string } | undefined)?.category,
      );

      const [item] = await tx.orm
        .insert(materials)
        .values({
          ...values,
          materialCode,
          // Generated numbers are already normalized, but the key is derived the same
          // way a renamed one will be — so the two paths can't disagree about what the
          // uniqueness is computed from.
          materialCodeKey: materialCode.trim().toLowerCase(),
        })
        .returning();

      const created = packagings.length
        ? await tx.orm
            .insert(materialPackagings)
            .values(
              packagings.map((p) => ({
                ...p,
                materialId: item.id,
                orgId: item.orgId,
              })),
            )
            .returning()
        : [];

      return { item, packagings: created };
    }),

  /**
   * One part, scoped to its org (tenant isolation on read), with its creator's name and the unit
   * and MSL level resolved to the words a screen prints.
   */
  findById: async (
    orgId: string,
    id: string,
  ): Promise<InventoryItemDetailRow | undefined> => {
    const rows = await db.orm
      .select({
        ...getTableColumns(materials),
        createdByName: users.fullName,
        baseUomCode: globalUoms.code,
        baseUomName: globalUoms.name,
        baseUomSymbol: globalUoms.symbol,
        mslCode: globalMslLevels.code,
        mslName: globalMslLevels.name,
        mslFloorLife: globalMslLevels.floorLife,
      })
      .from(materials)
      .innerJoin(globalUoms, eq(globalUoms.id, materials.baseUomId))
      .leftJoin(globalMslLevels, eq(globalMslLevels.id, materials.mslLevelId))
      // Left: the membership may be gone (set null on delete), and the part outlives it.
      .leftJoin(memberships, eq(memberships.id, materials.createdByMembershipId))
      .leftJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(materials.id, id), eq(materials.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** An MSL level, for the existence check an edit needs before the FK would refuse it. */
  findMslLevelById: async (id: string) => {
    const rows = await db.orm
      .select({ id: globalMslLevels.id, status: globalMslLevels.status })
      .from(globalMslLevels)
      .where(eq(globalMslLevels.id, id))
      .limit(1);
    return rows[0];
  },

  /**
   * Whether the ledger has ever moved this item. A zeroed position still counts — the history
   * is what a tracking-method change would contradict, not the current balance.
   */
  hasStockHistory: async (orgId: string, materialId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: stockMovements.id })
      .from(stockMovements)
      .where(
        and(eq(stockMovements.orgId, orgId), eq(stockMovements.materialId, materialId)),
      )
      .limit(1);
    return rows.length > 0;
  },

  /**
   * A part's packaging forms, oldest first. Scoped by org as well as item.
   *
   * The form's NAME is resolved here alongside its id: the client renders "Tape & Reel", and
   * making it fetch the packaging master to turn a uuid into a word would be a second request
   * for something this query already has in reach.
   */
  findPackagings: async (
    orgId: string,
    itemId: string,
  ): Promise<MaterialPackagingWithName[]> =>
    db.orm
      .select({
        ...getTableColumns(materialPackagings),
        packagingName: sql<
          string | null
        >`(SELECT p.name FROM global_packagings p WHERE p.id = ${materialPackagings.packagingId})`,
      })
      .from(materialPackagings)
      .where(
        and(
          eq(materialPackagings.materialId, itemId),
          eq(materialPackagings.orgId, orgId),
        ),
      )
      .orderBy(asc(materialPackagings.createdAt)),

  /**
   * A page of the org's inventory with its roll-ups. The totals come from a correlated
   * aggregate rather than a join, so a part with three forms stays one row and
   * `count(*)` on the page is not inflated by the join fan-out.
   */
  list: async (
    orgId: string,
    opts: {
      search?: string;
      inStock?: boolean;
      packagingId?: string;
      lowStock?: boolean;
      reserved?: boolean;
      category?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: InventoryItemSummaryRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;

    /**
     * ON HAND, summed from the ledger's projection rather than stored on the item.
     *
     * It was `sum(inventory_item_packagings.stock)` — a number somebody could PATCH. It is now
     * derived, which is what makes "no stock-edit shortcuts" true rather than merely intended:
     * there is no column left to write.
     *
     * This is ON HAND and not "available": it includes quarantined, rejected and expired
     * material. What may actually be issued is a different question with its own filters, and
     * deliberately has no field of this name anywhere.
     */
    const totalStock = sql<number>`coalesce((
      select sum(${stockPositions.quantity})::int
      from ${stockPositions}
      where ${stockPositions.materialId} = ${materials.id}
        and ${stockPositions.orgId} = ${materials.orgId}
    ), 0)`;
    /*
     * USABLE: quality-cleared, in date, unblocked and our own — what could ship today, less what
     * is already picked against a pile. The same test as the stock check's
     * `sumShippableByMaterial`, so the list and the Stock check tab agree on a part.
     */
    const usableStock = sql<number>`coalesce((
      select sum(${stockPositions.quantity} - ${stockPositions.reservedQuantity})::int
      from ${stockPositions}
      left join ${lots} on ${lots.id} = ${stockPositions.lotId}
      where ${stockPositions.materialId} = ${materials.id}
        and ${stockPositions.orgId} = ${materials.orgId}
        and ${stockPositions.qualityState} = 'available'
        and coalesce(${lots.status}::text, 'active') not in ('expired', 'blocked')
        and (${lots.expiryDate} is null or ${lots.expiryDate} >= current_date)
        and coalesce(${lots.kind}::text, 'purchase') <> 'free_issue'
    ), 0)`;
    // Held for projects by stock reservations, summed over the partial index on live rows.
    const reservedStock = sql<number>`coalesce((
      select sum(${stockReservations.quantity})::int
      from ${stockReservations}
      where ${stockReservations.materialId} = ${materials.id}
        and ${stockReservations.orgId} = ${materials.orgId}
        and ${stockReservations.status} = 'active'
    ), 0)`;
    const packagingCount = sql<number>`coalesce((
      select count(*)::int
      from ${materialPackagings}
      where ${materialPackagings.materialId} = ${materials.id}
    ), 0)`;
    // Where the on-hand quantity actually sits, so the list can show the bin put-away chose
    // without a second request per row. Distinct because one bin can hold several lots.
    const stockLocations = sql<string>`coalesce((
      select string_agg(distinct ${bins.binCode}, ', ' order by ${bins.binCode})
      from ${stockPositions}
      inner join ${bins} on ${bins.id} = ${stockPositions.binId}
      where ${stockPositions.materialId} = ${materials.id}
        and ${stockPositions.orgId} = ${materials.orgId}
        and ${stockPositions.quantity} > 0
    ), '')`;

    const scope = and(
      eq(materials.orgId, orgId),
      opts.search
        ? or(
            ilike(sql`${materials.specs}->>'mpn'`, likePattern(opts.search)),
            ilike(materials.materialCode, likePattern(opts.search)),
            ilike(materials.description, likePattern(opts.search)),
          )
        : undefined,
      opts.category ? sql`${materials.specs}->>'category' = ${opts.category}` : undefined,
      // "Has any of it" — an EXISTS rather than a total > 0, so it can stop at the first
      // form holding stock and can use the partial in-stock index.
      // "Has any of it" — an EXISTS rather than a total > 0, so it stops at the first position
      // holding stock instead of summing every bin and lot the item sits in.
      opts.inStock === true
        ? sql`exists (
            select 1 from ${stockPositions}
            where ${stockPositions.materialId} = ${materials.id}
              and ${stockPositions.orgId} = ${materials.orgId}
              and ${stockPositions.quantity} > 0
          )`
        : undefined,
      opts.inStock === false
        ? sql`not exists (
            select 1 from ${stockPositions}
            where ${stockPositions.materialId} = ${materials.id}
              and ${stockPositions.orgId} = ${materials.orgId}
              and ${stockPositions.quantity} > 0
          )`
        : undefined,
      // "Held in this form at all" — the item matches if ANY of its forms is the one
      // asked for. The parameter is cast to the enum explicitly so Postgres compares
      // enum-to-enum rather than having to infer the type of a bare placeholder.
      opts.packagingId
        ? sql`exists (
            select 1 from ${materialPackagings}
            where ${materialPackagings.materialId} = ${materials.id}
              and ${materialPackagings.packagingId} = ${opts.packagingId}::uuid
          )`
        : undefined,
      // The reorder list: any form sitting below the minimum the org will sell it in.
      // `moq IS NOT NULL` is load-bearing — a form with no MOQ declared has no threshold
      // to be under, and `stock < NULL` is NULL (never true) rather than a match, so
      // without the guard the filter would silently mean something narrower than it says.
      /**
       * The reorder list: on hand below the smallest quantity the org will sell the part in.
       *
       * THE COMPARISON CHANGED SHAPE with the model, and deliberately. It used to ask whether
       * any FORM's own pile was under that form's MOQ, which was only ever meaningful because
       * stock was stored per form. On hand is a property of the ITEM, so the question is now
       * "is the item short", compared against the lowest MOQ any of its forms declares.
       *
       * `moq IS NOT NULL` stays load-bearing: a form with no MOQ has no threshold to be under,
       * and `x < NULL` is NULL rather than false, so without the guard the filter would quietly
       * mean something narrower than it says.
       */
      opts.lowStock === true
        ? sql`(select min(${materialPackagings.moq})
                 from ${materialPackagings}
                where ${materialPackagings.materialId} = ${materials.id}
                  and ${materialPackagings.moq} is not null) > ${totalStock}`
        : undefined,
      // Parts some project holds stock of.
      opts.reserved === true
        ? sql`exists (
            select 1 from ${stockReservations}
            where ${stockReservations.materialId} = ${materials.id}
              and ${stockReservations.orgId} = ${materials.orgId}
              and ${stockReservations.status} = 'active'
          )`
        : undefined,
      opts.lowStock === false
        ? sql`coalesce((select min(${materialPackagings.moq})
                          from ${materialPackagings}
                         where ${materialPackagings.materialId} = ${materials.id}
                           and ${materialPackagings.moq} is not null) <= ${totalStock}, true)`
        : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: materials.id,
          orgId: materials.orgId,
          componentId: materials.componentId,

          manufacturer: materials.manufacturer,
          materialCode: materials.materialCode,
          materialCodeKey: materials.materialCodeKey,
          itemType: materials.itemType,
          specs: materials.specs,
          description: materials.description,
          name: materials.name,
          revision: materials.revision,
          createdByMembershipId: materials.createdByMembershipId,
          createdByName: users.fullName,
          createdAt: materials.createdAt,
          updatedAt: materials.updatedAt,
          totalStock,
          usableStock,
          reservedStock,
          packagingCount,
          stockLocations,
        })
        .from(materials)
        // Resolve the creator's name via membership -> user (left: the membership may be
        // gone). Joined rather than fetched per row so the list stays one query.
        .leftJoin(memberships, eq(memberships.id, materials.createdByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(scope)
        // id is the unique tiebreaker: created_at can tie on bulk import, and with offset
        // paging a non-unique sort key can skip or duplicate rows across pages.
        .orderBy(dir(materials.createdAt), dir(materials.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(materials)
        .where(scope),
    ]);

    return { rows, total };
  },

  /**
   * A unit, for the base-unit rule. `category` is the reason this read exists: a `packaging`
   * unit cannot be an item's base unit, and no foreign key can say so because the category
   * lives on `globalUoms` rather than on the referencing row.
   */
  findUomById: async (id: string) => {
    const rows = await db.orm
      .select({
        id: globalUoms.id,
        code: globalUoms.code,
        category: globalUoms.category,
        status: globalUoms.status,
      })
      .from(globalUoms)
      .where(eq(globalUoms.id, id))
      .limit(1);
    return rows[0];
  },

  /** Update a part's descriptive and policy fields. Returns undefined if the org owns no such
   *  part, so the caller can 404 without a prior read. */
  update: async (
    orgId: string,
    id: string,
    values: InventoryItemEdit,
  ): Promise<MaterialRow | undefined> => {
    const [item] = await db.orm
      .update(materials)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(materials.id, id), eq(materials.orgId, orgId)))
      .returning();
    return item;
  },

  /** Add a packaging form to a part. */
  addPackaging: async (
    orgId: string,
    itemId: string,
    values: NewPackaging,
  ): Promise<MaterialPackagingWithName> => {
    const [packaging] = await db.orm
      .insert(materialPackagings)
      .values({ ...values, materialId: itemId, orgId })
      // The form's name comes back with the row, so the response a client renders straight into
      // a list is the same shape as the one a re-read would give it.
      .returning({
        ...getTableColumns(materialPackagings),
        packagingName: sql<
          string | null
        >`(SELECT p.name FROM global_packagings p WHERE p.id = ${materialPackagings.packagingId})`,
      });
    return packaging;
  },

  /** Update a form's pricing. Quantity changes go through stock movements, not this row. */
  updatePackaging: async (
    orgId: string,
    itemId: string,
    packagingId: string,
    values: Partial<NewPackaging>,
  ): Promise<MaterialPackagingWithName | undefined> => {
    const [packaging] = await db.orm
      .update(materialPackagings)
      .set({ ...values, updatedAt: new Date() })
      .where(
        and(
          eq(materialPackagings.id, packagingId),
          eq(materialPackagings.materialId, itemId),
          eq(materialPackagings.orgId, orgId),
        ),
      )
      .returning({
        ...getTableColumns(materialPackagings),
        packagingName: sql<
          string | null
        >`(SELECT p.name FROM global_packagings p WHERE p.id = ${materialPackagings.packagingId})`,
      });
    return packaging;
  },

  /** Remove a packaging form. */
  removePackaging: async (
    orgId: string,
    itemId: string,
    packagingId: string,
  ): Promise<boolean> => {
    const [removed] = await db.orm
      .delete(materialPackagings)
      .where(
        and(
          eq(materialPackagings.id, packagingId),
          eq(materialPackagings.materialId, itemId),
          eq(materialPackagings.orgId, orgId),
        ),
      )
      .returning({ id: materialPackagings.id });
    return removed !== undefined;
  },
});

export type InventoryRepository = ReturnType<typeof createInventoryRepository>;
