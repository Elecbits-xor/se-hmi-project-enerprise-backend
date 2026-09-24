import {
  type SQL,
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  ilike,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import { CHECK_VIOLATION, UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import {
  aisles,
  bins,
  memberships,
  racks,
  shelves,
  users,
  warehouses,
  zones,
} from '../../db/schema/index.js';
import type {
  AisleRow,
  BinRow,
  RackRow,
  ShelfRow,
  ZoneRow,
} from '../../db/schema/index.js';
import type {
  StorageLocationStatus,
  WarehouseStatus,
} from '../../shared/constants/constants.js';
import { allocateOrgCode, orgCodeKey } from '../org-codes/org-code.repository.js';

/**
 * Storage-grid data access: zones, aisles, racks, shelves and bins.
 *
 * Five near-identical sets of methods, written out rather than generated from a table of
 * descriptors. The generic version reads as one method and compiles as a cast: the five
 * tables have different column sets, different legal ancestors and different sort keys, so a
 * shared builder would have to be typed loosely enough to accept all of them — and a
 * mistyped column in a query is precisely what the strict setting here exists to catch.
 */

/** Each level's row with its creator's name resolved, which every read that becomes a
 *  response needs — an id alone would make a client fetch a member per row. */
export type ZoneWithCreator = ZoneRow & { createdByName: string | null };
export type AisleWithCreator = AisleRow & { createdByName: string | null };
export type RackWithCreator = RackRow & { createdByName: string | null };
export type ShelfWithCreator = ShelfRow & { createdByName: string | null };
export type BinWithCreator = BinRow & { createdByName: string | null };

/**
 * The minimum the service needs of a row being named as somebody's parent: does it exist in
 * this org, is it still in service, and is it in the SAME building. Deliberately not the full
 * row — a parent check should not pull an ancestor's dimensions and load ratings along with
 * it.
 */
export type StorageParentRef = {
  id: string;
  warehouseId: string;
  status: StorageLocationStatus;
};

/**
 * What the service supplies to create a level. Both code columns are absent because they are
 * allocated inside the create transaction, and `status` because it starts at the column
 * default — a caller cannot create a location already retired.
 */
type Generated = 'id' | 'createdAt' | 'updatedAt' | 'status';

export type NewZone = Omit<
  typeof zones.$inferInsert,
  Generated | 'zoneCode' | 'zoneCodeKey'
>;
export type NewAisle = Omit<
  typeof aisles.$inferInsert,
  Generated | 'aisleCode' | 'aisleCodeKey'
>;
export type NewRack = Omit<
  typeof racks.$inferInsert,
  Generated | 'rackCode' | 'rackCodeKey'
>;
export type NewShelf = Omit<
  typeof shelves.$inferInsert,
  Generated | 'shelfCode' | 'shelfCodeKey'
>;
export type NewBin = Omit<typeof bins.$inferInsert, Generated | 'binCode' | 'binCodeKey'>;

/**
 * The fields an edit may touch, per level. `warehouseId` is absent by TYPE rather than merely
 * rejected by Zod: a bin that moves to another building is a different physical location with
 * its own label, and a repository that would accept the column leaves that guarantee resting
 * on nobody calling it that way.
 */
export type ZoneEdit = Partial<
  Pick<
    typeof zones.$inferInsert,
    | 'name'
    | 'isEsdProtected'
    | 'minTemperatureC'
    | 'maxTemperatureC'
    | 'maxRelativeHumidityPercent'
    | 'status'
  >
>;

export type AisleEdit = Partial<
  Pick<typeof aisles.$inferInsert, 'name' | 'zoneId' | 'traversalSequence' | 'status'>
>;

export type RackEdit = Partial<
  Pick<typeof racks.$inferInsert, 'name' | 'aisleId' | 'zoneId' | 'maxLoadKg' | 'status'>
>;

export type ShelfEdit = Partial<
  Pick<
    typeof shelves.$inferInsert,
    | 'name'
    | 'rackId'
    | 'aisleId'
    | 'zoneId'
    | 'levelNumber'
    | 'heightFromFloorMm'
    | 'maxLoadKg'
    | 'status'
  >
>;

export type BinEdit = Partial<
  Pick<
    typeof bins.$inferInsert,
    | 'name'
    | 'shelfId'
    | 'rackId'
    | 'aisleId'
    | 'zoneId'
    | 'lengthMm'
    | 'widthMm'
    | 'heightMm'
    | 'allowsMixedItems'
    | 'status'
  >
>;

/** Which rule the database rejected a storage write on. */
export type StorageConflict =
  | 'zoneCode'
  | 'aisleCode'
  | 'rackCode'
  | 'shelfCode'
  | 'binCode'
  | 'temperatureBand'
  | 'oneParent';

/**
 * Name WHICH rule a write broke, or undefined for any other error.
 *
 * The five code collisions are unreachable in normal operation — codes are server-allocated
 * from counters that only move forward — and are kept for the case that WOULD collide: a
 * counter rewound by a restore. The two check constraints are genuinely reachable, because
 * each compares a value the request sent against one already in the row, which no request
 * schema can see: `PATCH { minTemperatureC: 30 }` against a stored maximum of 25, or an
 * ancestor set on a row that already has a different one.
 *
 * Unwrapped through `pgErrorOf` rather than read directly: what a failed write throws is
 * Drizzle's wrapper, whose own shape carries neither `code` nor `constraint`.
 */
export const storageConflictOf = (err: unknown): StorageConflict | undefined => {
  const pgError = pgErrorOf(err);
  if (!pgError) return undefined;

  if (pgError.code === UNIQUE_VIOLATION) {
    switch (pgError.constraint) {
      case 'uq_zones_org_code':
        return 'zoneCode';
      case 'uq_aisles_org_code':
        return 'aisleCode';
      case 'uq_racks_org_code':
        return 'rackCode';
      case 'uq_shelves_org_code':
        return 'shelfCode';
      case 'uq_bins_org_code':
        return 'binCode';
      default:
        return undefined;
    }
  }

  if (pgError.code === CHECK_VIOLATION) {
    if (pgError.constraint === 'zones_temperature_band_chk') return 'temperatureBand';
    // One rule, three tables — the caller's mistake and the message are the same whichever
    // level rejected it.
    if (pgError.constraint?.endsWith('_one_parent_chk')) return 'oneParent';
  }

  return undefined;
};

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/**
 * The creator's membership is joined twice over (membership → user) on every level, so it
 * gets aliases: without them a future second membership join on the same query would resolve
 * both people to the same row.
 */
const creatorMembership = alias(memberships, 'creator_membership');
const creatorUser = alias(users, 'creator_user');

/**
 * Order by a nullable position column, low first for `asc`, with unpositioned rows LAST
 * either way. A location nobody has sequenced is not "before everything" — it is the one the
 * floor has not been measured for, and it belongs at the end of a picker's route rather than
 * at the head of it. Drizzle has no nulls-last modifier, hence the fragment.
 */
const positionOrder = (column: SQL | ReturnType<typeof sql>, dir: 'asc' | 'desc'): SQL =>
  dir === 'asc' ? sql`${column} asc nulls last` : sql`${column} desc nulls last`;

export const createStorageRepository = (db: DbClient) => ({
  /**
   * The building a location claims to be in. Read here rather than through the facilities
   * repository because this is the only fact the grid needs of it — that it is this org's and
   * still in service — and a check before an insert should not be a joined read of a row the
   * response will never carry.
   */
  findWarehouse: async (
    orgId: string,
    id: string,
  ): Promise<{ id: string; status: WarehouseStatus } | undefined> => {
    const rows = await db.orm
      .select({ id: warehouses.id, status: warehouses.status })
      .from(warehouses)
      .where(and(eq(warehouses.id, id), eq(warehouses.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  // --- Parent refs ----------------------------------------------------------

  findZoneRef: async (
    orgId: string,
    id: string,
  ): Promise<StorageParentRef | undefined> => {
    const rows = await db.orm
      .select({ id: zones.id, warehouseId: zones.warehouseId, status: zones.status })
      .from(zones)
      .where(and(eq(zones.id, id), eq(zones.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  findAisleRef: async (
    orgId: string,
    id: string,
  ): Promise<StorageParentRef | undefined> => {
    const rows = await db.orm
      .select({ id: aisles.id, warehouseId: aisles.warehouseId, status: aisles.status })
      .from(aisles)
      .where(and(eq(aisles.id, id), eq(aisles.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  findRackRef: async (
    orgId: string,
    id: string,
  ): Promise<StorageParentRef | undefined> => {
    const rows = await db.orm
      .select({ id: racks.id, warehouseId: racks.warehouseId, status: racks.status })
      .from(racks)
      .where(and(eq(racks.id, id), eq(racks.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  findShelfRef: async (
    orgId: string,
    id: string,
  ): Promise<StorageParentRef | undefined> => {
    const rows = await db.orm
      .select({
        id: shelves.id,
        warehouseId: shelves.warehouseId,
        status: shelves.status,
      })
      .from(shelves)
      .where(and(eq(shelves.id, id), eq(shelves.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  // --- Zones ----------------------------------------------------------------

  createZone: async (values: NewZone): Promise<ZoneRow> =>
    db.transaction(async (tx) => {
      const zoneCode = await allocateOrgCode(tx, values.orgId, 'zone');
      const [zone] = await tx.orm
        .insert(zones)
        .values({ ...values, zoneCode, zoneCodeKey: orgCodeKey(zoneCode) })
        .returning();
      return zone;
    }),

  findZoneById: async (
    orgId: string,
    id: string,
  ): Promise<ZoneWithCreator | undefined> => {
    const rows = await db.orm
      .select({ ...getTableColumns(zones), createdByName: creatorUser.fullName })
      .from(zones)
      .leftJoin(creatorMembership, eq(creatorMembership.id, zones.createdByMembershipId))
      .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
      .where(and(eq(zones.id, id), eq(zones.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  listZones: async (
    orgId: string,
    opts: {
      search?: string;
      status?: StorageLocationStatus;
      warehouseId?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: ZoneWithCreator[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const scope = and(
      eq(zones.orgId, orgId),
      opts.search
        ? or(
            ilike(zones.name, likePattern(opts.search)),
            ilike(zones.zoneCode, likePattern(opts.search)),
          )
        : undefined,
      opts.status ? eq(zones.status, opts.status) : undefined,
      opts.warehouseId ? eq(zones.warehouseId, opts.warehouseId) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({ ...getTableColumns(zones), createdByName: creatorUser.fullName })
        .from(zones)
        .leftJoin(
          creatorMembership,
          eq(creatorMembership.id, zones.createdByMembershipId),
        )
        .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
        .where(scope)
        // id is the unique tiebreaker: created_at ties when a grid is imported in one go, and
        // with offset paging a non-unique sort key can skip or repeat rows between pages.
        .orderBy(dir(zones.createdAt), dir(zones.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(zones)
        .where(scope),
    ]);

    return { rows, total };
  },

  updateZone: async (
    orgId: string,
    id: string,
    values: ZoneEdit,
  ): Promise<ZoneRow | undefined> => {
    const [zone] = await db.orm
      .update(zones)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(zones.id, id), eq(zones.orgId, orgId)))
      .returning();
    return zone;
  },

  // --- Aisles ---------------------------------------------------------------

  createAisle: async (values: NewAisle): Promise<AisleRow> =>
    db.transaction(async (tx) => {
      const aisleCode = await allocateOrgCode(tx, values.orgId, 'aisle');
      const [aisle] = await tx.orm
        .insert(aisles)
        .values({ ...values, aisleCode, aisleCodeKey: orgCodeKey(aisleCode) })
        .returning();
      return aisle;
    }),

  findAisleById: async (
    orgId: string,
    id: string,
  ): Promise<AisleWithCreator | undefined> => {
    const rows = await db.orm
      .select({ ...getTableColumns(aisles), createdByName: creatorUser.fullName })
      .from(aisles)
      .leftJoin(creatorMembership, eq(creatorMembership.id, aisles.createdByMembershipId))
      .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
      .where(and(eq(aisles.id, id), eq(aisles.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  listAisles: async (
    orgId: string,
    opts: {
      search?: string;
      status?: StorageLocationStatus;
      warehouseId?: string;
      zoneId?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: AisleWithCreator[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const scope = and(
      eq(aisles.orgId, orgId),
      opts.search
        ? or(
            ilike(aisles.name, likePattern(opts.search)),
            ilike(aisles.aisleCode, likePattern(opts.search)),
          )
        : undefined,
      opts.status ? eq(aisles.status, opts.status) : undefined,
      opts.warehouseId ? eq(aisles.warehouseId, opts.warehouseId) : undefined,
      opts.zoneId ? eq(aisles.zoneId, opts.zoneId) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({ ...getTableColumns(aisles), createdByName: creatorUser.fullName })
        .from(aisles)
        .leftJoin(
          creatorMembership,
          eq(creatorMembership.id, aisles.createdByMembershipId),
        )
        .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
        .where(scope)
        // Walk order first, because that is the whole reason an aisle carries a sequence: a
        // list sorted by anything else is not the order a picker moves through the building.
        .orderBy(
          positionOrder(sql`${aisles.traversalSequence}`, opts.sort),
          dir(aisles.createdAt),
          dir(aisles.id),
        )
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(aisles)
        .where(scope),
    ]);

    return { rows, total };
  },

  updateAisle: async (
    orgId: string,
    id: string,
    values: AisleEdit,
  ): Promise<AisleRow | undefined> => {
    const [aisle] = await db.orm
      .update(aisles)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(aisles.id, id), eq(aisles.orgId, orgId)))
      .returning();
    return aisle;
  },

  // --- Racks ----------------------------------------------------------------

  createRack: async (values: NewRack): Promise<RackRow> =>
    db.transaction(async (tx) => {
      const rackCode = await allocateOrgCode(tx, values.orgId, 'rack');
      const [rack] = await tx.orm
        .insert(racks)
        .values({ ...values, rackCode, rackCodeKey: orgCodeKey(rackCode) })
        .returning();
      return rack;
    }),

  findRackById: async (
    orgId: string,
    id: string,
  ): Promise<RackWithCreator | undefined> => {
    const rows = await db.orm
      .select({ ...getTableColumns(racks), createdByName: creatorUser.fullName })
      .from(racks)
      .leftJoin(creatorMembership, eq(creatorMembership.id, racks.createdByMembershipId))
      .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
      .where(and(eq(racks.id, id), eq(racks.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  listRacks: async (
    orgId: string,
    opts: {
      search?: string;
      status?: StorageLocationStatus;
      warehouseId?: string;
      aisleId?: string;
      zoneId?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: RackWithCreator[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const scope = and(
      eq(racks.orgId, orgId),
      opts.search
        ? or(
            ilike(racks.name, likePattern(opts.search)),
            ilike(racks.rackCode, likePattern(opts.search)),
          )
        : undefined,
      opts.status ? eq(racks.status, opts.status) : undefined,
      opts.warehouseId ? eq(racks.warehouseId, opts.warehouseId) : undefined,
      opts.aisleId ? eq(racks.aisleId, opts.aisleId) : undefined,
      opts.zoneId ? eq(racks.zoneId, opts.zoneId) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({ ...getTableColumns(racks), createdByName: creatorUser.fullName })
        .from(racks)
        .leftJoin(
          creatorMembership,
          eq(creatorMembership.id, racks.createdByMembershipId),
        )
        .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
        .where(scope)
        .orderBy(dir(racks.createdAt), dir(racks.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(racks)
        .where(scope),
    ]);

    return { rows, total };
  },

  updateRack: async (
    orgId: string,
    id: string,
    values: RackEdit,
  ): Promise<RackRow | undefined> => {
    const [rack] = await db.orm
      .update(racks)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(racks.id, id), eq(racks.orgId, orgId)))
      .returning();
    return rack;
  },

  // --- Shelves --------------------------------------------------------------

  createShelf: async (values: NewShelf): Promise<ShelfRow> =>
    db.transaction(async (tx) => {
      const shelfCode = await allocateOrgCode(tx, values.orgId, 'shelf');
      const [shelf] = await tx.orm
        .insert(shelves)
        .values({ ...values, shelfCode, shelfCodeKey: orgCodeKey(shelfCode) })
        .returning();
      return shelf;
    }),

  findShelfById: async (
    orgId: string,
    id: string,
  ): Promise<ShelfWithCreator | undefined> => {
    const rows = await db.orm
      .select({ ...getTableColumns(shelves), createdByName: creatorUser.fullName })
      .from(shelves)
      .leftJoin(
        creatorMembership,
        eq(creatorMembership.id, shelves.createdByMembershipId),
      )
      .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
      .where(and(eq(shelves.id, id), eq(shelves.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  listShelves: async (
    orgId: string,
    opts: {
      search?: string;
      status?: StorageLocationStatus;
      warehouseId?: string;
      rackId?: string;
      aisleId?: string;
      zoneId?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: ShelfWithCreator[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const scope = and(
      eq(shelves.orgId, orgId),
      opts.search
        ? or(
            ilike(shelves.name, likePattern(opts.search)),
            ilike(shelves.shelfCode, likePattern(opts.search)),
          )
        : undefined,
      opts.status ? eq(shelves.status, opts.status) : undefined,
      opts.warehouseId ? eq(shelves.warehouseId, opts.warehouseId) : undefined,
      opts.rackId ? eq(shelves.rackId, opts.rackId) : undefined,
      opts.aisleId ? eq(shelves.aisleId, opts.aisleId) : undefined,
      opts.zoneId ? eq(shelves.zoneId, opts.zoneId) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({ ...getTableColumns(shelves), createdByName: creatorUser.fullName })
        .from(shelves)
        .leftJoin(
          creatorMembership,
          eq(creatorMembership.id, shelves.createdByMembershipId),
        )
        .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
        .where(scope)
        // Bottom level first when ascending: a rack read in level order is how it is walked
        // and how its labels are printed, which sorting by creation time would scramble.
        .orderBy(
          positionOrder(sql`${shelves.levelNumber}`, opts.sort),
          dir(shelves.createdAt),
          dir(shelves.id),
        )
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(shelves)
        .where(scope),
    ]);

    return { rows, total };
  },

  updateShelf: async (
    orgId: string,
    id: string,
    values: ShelfEdit,
  ): Promise<ShelfRow | undefined> => {
    const [shelf] = await db.orm
      .update(shelves)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(shelves.id, id), eq(shelves.orgId, orgId)))
      .returning();
    return shelf;
  },

  // --- Bins -----------------------------------------------------------------

  createBin: async (values: NewBin): Promise<BinRow> =>
    db.transaction(async (tx) => {
      const binCode = await allocateOrgCode(tx, values.orgId, 'bin');
      const [bin] = await tx.orm
        .insert(bins)
        .values({ ...values, binCode, binCodeKey: orgCodeKey(binCode) })
        .returning();
      return bin;
    }),

  findBinById: async (orgId: string, id: string): Promise<BinWithCreator | undefined> => {
    const rows = await db.orm
      .select({ ...getTableColumns(bins), createdByName: creatorUser.fullName })
      .from(bins)
      .leftJoin(creatorMembership, eq(creatorMembership.id, bins.createdByMembershipId))
      .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
      .where(and(eq(bins.id, id), eq(bins.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  listBins: async (
    orgId: string,
    opts: {
      search?: string;
      status?: StorageLocationStatus;
      warehouseId?: string;
      shelfId?: string;
      rackId?: string;
      aisleId?: string;
      zoneId?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: BinWithCreator[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const scope = and(
      eq(bins.orgId, orgId),
      opts.search
        ? or(
            ilike(bins.name, likePattern(opts.search)),
            ilike(bins.binCode, likePattern(opts.search)),
          )
        : undefined,
      opts.status ? eq(bins.status, opts.status) : undefined,
      opts.warehouseId ? eq(bins.warehouseId, opts.warehouseId) : undefined,
      opts.shelfId ? eq(bins.shelfId, opts.shelfId) : undefined,
      opts.rackId ? eq(bins.rackId, opts.rackId) : undefined,
      opts.aisleId ? eq(bins.aisleId, opts.aisleId) : undefined,
      opts.zoneId ? eq(bins.zoneId, opts.zoneId) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({ ...getTableColumns(bins), createdByName: creatorUser.fullName })
        .from(bins)
        .leftJoin(creatorMembership, eq(creatorMembership.id, bins.createdByMembershipId))
        .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
        .where(scope)
        .orderBy(dir(bins.createdAt), dir(bins.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(bins)
        .where(scope),
    ]);

    return { rows, total };
  },

  updateBin: async (
    orgId: string,
    id: string,
    values: BinEdit,
  ): Promise<BinRow | undefined> => {
    const [bin] = await db.orm
      .update(bins)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(bins.id, id), eq(bins.orgId, orgId)))
      .returning();
    return bin;
  },
});

export type StorageRepository = ReturnType<typeof createStorageRepository>;
