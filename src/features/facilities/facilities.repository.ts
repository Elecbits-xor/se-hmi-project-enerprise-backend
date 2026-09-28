import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  ilike,
  inArray,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import {
  addresses,
  memberships,
  plants,
  users,
  bins,
  warehouses,
} from '../../db/schema/index.js';
import type { AddressRow, PlantRow, WarehouseRow } from '../../db/schema/index.js';
import type { PlantStatus, WarehouseStatus } from '../../shared/constants/constants.js';
import { allocateOrgCode, orgCodeKey } from '../org-codes/org-code.repository.js';

/** Facilities data access — the only place this feature touches the DB. */

/**
 * A facility row with both of its people resolved to names and its address joined whole.
 * Every read that becomes a response carries them, because the API reports a manager and a
 * creator as `{ id, name }` and an address as the address — an id alone would make a client
 * fetch a member and an address per row just to render a table. Every join is LEFT and every
 * joined value independently nullable: the membership FK is set-null, so the facility
 * outlives the person; a membership can outlive the user setting a name; and a site is often
 * recorded before anyone knows where it is.
 */
export type PlantWithNames = PlantRow & {
  managerName: string | null;
  createdByName: string | null;
  address: AddressRow | null;
};

/** A plant list row plus the roll-up the table renders, computed in SQL. */
export type PlantSummaryRow = PlantWithNames & { activeWarehouseCount: number };

export type WarehouseWithNames = WarehouseRow & {
  managerName: string | null;
  createdByName: string | null;
  address: AddressRow | null;
};

/**
 * What the service supplies to create a facility. Neither code is among them — both are
 * allocated from the org's counters inside the create transaction — and neither is
 * `status`, which starts at the column default so a caller cannot create a site already
 * retired.
 */
export type NewPlant = Omit<
  typeof plants.$inferInsert,
  'id' | 'createdAt' | 'updatedAt' | 'plantCode' | 'plantCodeKey' | 'status'
>;

export type NewWarehouse = Omit<
  typeof warehouses.$inferInsert,
  'id' | 'createdAt' | 'updatedAt' | 'warehouseCode' | 'warehouseCodeKey' | 'status'
>;

/**
 * The only plant fields an edit may touch. The code is absent by TYPE, not merely rejected
 * by Zod: the request schema is one boundary, and a repository that would happily accept
 * `{ plantCode }` leaves the guarantee resting on nobody calling it that way.
 */
export type PlantEdit = Partial<
  Pick<
    typeof plants.$inferInsert,
    'name' | 'addressId' | 'timezone' | 'managerMembershipId' | 'note' | 'status'
  >
>;

/** The same for a building, plus the plant link that moves it between sites. */
export type WarehouseEdit = Partial<
  Pick<
    typeof warehouses.$inferInsert,
    'name' | 'plantId' | 'addressId' | 'managerMembershipId' | 'note' | 'status'
  >
>;

/**
 * Why a building named in a plant create cannot be taken onto the new site.
 *
 * Classified in the repository, inside the create transaction and under the lock it holds,
 * rather than by the service beforehand: a check made before the lock can be true when it is
 * made and false when the UPDATE runs, and then the site is created having silently linked a
 * building somebody else's request moved in the meantime.
 */
export type UnattachableWarehouse = {
  id: string;
  reason: 'not_found' | 'disabled' | 'already_on_plant';
};

/**
 * What creating a site found. The refusal carries no plant, because nothing is written when a
 * building turns out to be unattachable — the caller is never left with a half-made site to
 * clean up, and the org's plant counter is not moved for a create that did not happen.
 */
export type PlantCreation =
  | { outcome: 'created'; plant: PlantRow }
  | { outcome: 'unattachable_warehouses'; warehouses: UnattachableWarehouse[] };

/**
 * Which of the requested buildings cannot go onto a brand-new site, in the order they were
 * asked for so a form can mark its own rows.
 *
 * A row that came back from the scoped read missing is `not_found` whether it belongs to
 * another org or to nobody at all: the answer must not confirm that an id this caller will
 * never be shown exists somewhere else.
 *
 * `already_on_plant` is a refusal rather than a silent move. Moving a building between sites
 * is a decision with its own endpoint, and doing it as a side effect of creating a plant
 * would take a building off a live site without anyone asking for that.
 */
const unattachableWarehouses = (
  requested: readonly string[],
  found: readonly { id: string; status: WarehouseStatus; plantId: string | null }[],
): UnattachableWarehouse[] => {
  const byId = new Map(found.map((row) => [row.id, row]));

  return requested.flatMap((id): UnattachableWarehouse[] => {
    const row = byId.get(id);
    if (!row) return [{ id, reason: 'not_found' }];
    if (row.status === 'disabled') return [{ id, reason: 'disabled' }];
    if (row.plantId) return [{ id, reason: 'already_on_plant' }];
    return [];
  });
};

/** Which of the feature's uniqueness rules a write collided on. */
export type FacilitiesConflict = 'plantCode' | 'warehouseCode';

/**
 * Name WHICH identity a unique violation collided on, or undefined for any other error.
 *
 * Both cases are unreachable in normal operation — codes are server-allocated from
 * counters that only move forward, and no endpoint accepts one. They are kept as the
 * backstop for the case that WOULD collide: a counter rewound by a restore, handing out a
 * code an existing facility already holds. Better a named 409 than a 500.
 *
 * The error is unwrapped through `pgErrorOf` rather than read directly: what a failed write
 * throws is Drizzle's wrapper, whose own shape carries neither `code` nor `constraint`.
 */
export const facilitiesConflictOf = (err: unknown): FacilitiesConflict | undefined => {
  const pgError = pgErrorOf(err);
  if (pgError?.code !== UNIQUE_VIOLATION) return undefined;

  switch (pgError.constraint) {
    case 'uq_plants_org_code':
      return 'plantCode';
    case 'uq_warehouses_org_code':
      return 'warehouseCode';
    default:
      return undefined;
  }
};

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/**
 * The two memberships a facility row names are joined twice over, so each needs its own
 * alias — without them Postgres sees one `memberships` and one `users` and the manager and
 * the creator would resolve to the same person.
 */
const managerMembership = alias(memberships, 'manager_membership');
const managerUser = alias(users, 'manager_user');
const creatorMembership = alias(memberships, 'creator_membership');
const creatorUser = alias(users, 'creator_user');

/**
 * How a facility's address is joined: by id AND by org.
 *
 * The org half is redundant on rows written through this feature — the service proves the
 * address is the caller's before it is attached — and it is kept because it makes the join
 * itself unable to cross tenants. A row that somehow held another org's address id would
 * read back with no address rather than quietly rendering their street on our site's card.
 */
const addressJoin = (
  facilityOrgId: typeof plants.orgId | typeof warehouses.orgId,
  facilityAddressId: typeof plants.addressId | typeof warehouses.addressId,
) => and(eq(addresses.id, facilityAddressId), eq(addresses.orgId, facilityOrgId));

/**
 * The bins every warehouse needs before it can hold anything.
 *
 * `receiving` is where a GRN posts and where an IQC release leaves material until somebody puts
 * it away. `quality_hold` is where rejected material goes, as its own position rather than as a
 * deduction, so an NCR has something to point at. `scrap` is where condemned material goes once
 * an NCR says so — a state alone left it on the hold rack beside stock still awaiting a
 * decision, which is exactly the mix a quality auditor asks about.
 *
 * Exported so the backfill script can give the same bins to warehouses that existed before this
 * landed, and so there is exactly one definition of what "the system bins" are.
 */
export const SYSTEM_BINS = [
  { purpose: 'receiving' as const, name: 'Receiving' },
  { purpose: 'quality_hold' as const, name: 'Quality Hold' },
  { purpose: 'scrap' as const, name: 'Scrap' },
];

export const createSystemBins = async (
  tx: DbClient,
  warehouse: { id: string; orgId: string; warehouseCode: string },
): Promise<void> => {
  for (const spec of SYSTEM_BINS) {
    const binCode = await allocateOrgCode(tx, warehouse.orgId, 'bin');
    await tx.orm
      .insert(bins)
      .values({
        orgId: warehouse.orgId,
        warehouseId: warehouse.id,
        binCode,
        binCodeKey: orgCodeKey(binCode),
        name: `${spec.name} — ${warehouse.warehouseCode}`,
        purpose: spec.purpose,
        isSystemDefault: true,
        // Receiving and hold bins hold whatever arrives, so the single-item rule that protects a
        // picking face would stop the first delivery of the day.
        allowsMixedItems: true,
      })
      // `uq_bins_warehouse_system_purpose` is partial on is_system_default, so a re-run (the
      // backfill over a warehouse that already has them) is a no-op rather than a 409.
      .onConflictDoNothing();
  }
};

export const createFacilitiesRepository = (db: DbClient) => ({
  /**
   * Does this org own that address row? Asked before a facility points at one, because the
   * `addresses` FK proves the row exists but NOT that it belongs to the caller's org — so
   * without this a site could be labelled with another tenant's address.
   */
  addressExists: async (orgId: string, addressId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: addresses.id })
      .from(addresses)
      .where(and(eq(addresses.id, addressId), eq(addresses.orgId, orgId)))
      .limit(1);
    return rows.length > 0;
  },

  /**
   * Is that membership one of this org's? The same gap as the address above, and the one
   * `plants.manager_membership_id` documents: the FK cannot express tenancy, so a manager
   * from another company would otherwise be accepted. Not narrowed to a portal — a facility
   * is org-scoped, so a manager holding only the vendor face is a legitimate site manager.
   */
  membershipExists: async (orgId: string, membershipId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.id, membershipId), eq(memberships.orgId, orgId)))
      .limit(1);
    return rows.length > 0;
  },

  /**
   * Create a site, allocating its code in the same transaction (see allocateOrgCode), and in
   * that same transaction take the buildings named in `attachWarehouseIds` onto it.
   *
   * One transaction is the point: a site created and then attached in a second statement can
   * end up standing empty when the attach fails, and the caller has no way to tell that from
   * a site created deliberately empty.
   *
   * The buildings are read and classified BEFORE anything is written, so a refusal costs
   * nothing — the transaction has only taken locks at that point, which is why the early
   * return needs no rollback, and `allocateOrgCode` has not yet moved the org's counter, so
   * a rejected attempt does not consume PLT-002.
   *
   * `for('update')` is what makes the classification still true when the UPDATE runs: without
   * it a concurrent PATCH could attach the same building to another site in the gap between
   * the read and the write, and both sites would then believe they hold it.
   */
  createPlant: async (
    values: NewPlant,
    attachWarehouseIds: readonly string[] = [],
  ): Promise<PlantCreation> =>
    db.transaction(async (tx) => {
      // Scoped by org as well as by id, so an id belonging to another tenant simply does not
      // come back and is reported as unknown.
      const attachScope = and(
        inArray(warehouses.id, [...attachWarehouseIds]),
        eq(warehouses.orgId, values.orgId),
      );

      if (attachWarehouseIds.length > 0) {
        const candidates = await tx.orm
          .select({
            id: warehouses.id,
            status: warehouses.status,
            plantId: warehouses.plantId,
          })
          .from(warehouses)
          .where(attachScope)
          .for('update');

        const unattachable = unattachableWarehouses(attachWarehouseIds, candidates);
        if (unattachable.length > 0) {
          return { outcome: 'unattachable_warehouses', warehouses: unattachable };
        }
      }

      const plantCode = await allocateOrgCode(tx, values.orgId, 'plant');
      const [plant] = await tx.orm
        .insert(plants)
        .values({ ...values, plantCode, plantCodeKey: orgCodeKey(plantCode) })
        .returning();

      if (attachWarehouseIds.length > 0) {
        await tx.orm
          .update(warehouses)
          .set({ plantId: plant.id, updatedAt: new Date() })
          .where(attachScope);
      }

      return { outcome: 'created', plant };
    }),

  /** One site, scoped to its org (tenant isolation on read), with both names resolved. */
  findPlantById: async (
    orgId: string,
    id: string,
  ): Promise<PlantWithNames | undefined> => {
    const rows = await db.orm
      .select({
        ...getTableColumns(plants),
        managerName: managerUser.fullName,
        createdByName: creatorUser.fullName,
        address: addresses,
      })
      .from(plants)
      .leftJoin(managerMembership, eq(managerMembership.id, plants.managerMembershipId))
      .leftJoin(managerUser, eq(managerUser.id, managerMembership.userId))
      .leftJoin(creatorMembership, eq(creatorMembership.id, plants.createdByMembershipId))
      .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
      .leftJoin(addresses, addressJoin(plants.orgId, plants.addressId))
      .where(and(eq(plants.id, id), eq(plants.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** A page of the org's sites, each with its count of live buildings. */
  listPlants: async (
    orgId: string,
    opts: {
      search?: string;
      status?: PlantStatus;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: PlantSummaryRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;

    // Live buildings only: the count exists to answer "is anything still operating here"
    // before a site is retired, which a total including already-disabled ones would not.
    const activeWarehouseCount = sql<number>`coalesce((
      select count(*)::int
      from ${warehouses}
      where ${warehouses.plantId} = ${plants.id}
        and ${warehouses.status} = 'active'
    ), 0)`;

    const scope = and(
      eq(plants.orgId, orgId),
      opts.search
        ? or(
            ilike(plants.name, likePattern(opts.search)),
            ilike(plants.plantCode, likePattern(opts.search)),
          )
        : undefined,
      opts.status ? eq(plants.status, opts.status) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          ...getTableColumns(plants),
          managerName: managerUser.fullName,
          createdByName: creatorUser.fullName,
          address: addresses,
          activeWarehouseCount,
        })
        .from(plants)
        .leftJoin(managerMembership, eq(managerMembership.id, plants.managerMembershipId))
        .leftJoin(managerUser, eq(managerUser.id, managerMembership.userId))
        .leftJoin(
          creatorMembership,
          eq(creatorMembership.id, plants.createdByMembershipId),
        )
        .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
        .leftJoin(addresses, addressJoin(plants.orgId, plants.addressId))
        .where(scope)
        // id is the unique tiebreaker: created_at can tie when sites are provisioned
        // together, and with offset paging a non-unique sort key can skip or duplicate
        // rows across pages.
        .orderBy(dir(plants.createdAt), dir(plants.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(plants)
        .where(scope),
    ]);

    return { rows, total };
  },

  /** Update a site. Returns undefined if the org owns no such site, so the caller can 404
   *  without a prior read. */
  updatePlant: async (
    orgId: string,
    id: string,
    values: PlantEdit,
  ): Promise<PlantRow | undefined> => {
    const [plant] = await db.orm
      .update(plants)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(plants.id, id), eq(plants.orgId, orgId)))
      .returning();
    return plant;
  },

  /** Create a building, allocating its code in the same transaction. */
  /**
   * Create a warehouse AND the system bins it cannot receive without, in one transaction.
   *
   * A stock quantity names a bin — `stock_positions.bin_id` is NOT NULL, because booking material
   * to "somewhere in the building" is not expressible — so a warehouse with no bins could accept
   * no delivery at all. `docs/32` §4.4 flagged this as assumed and unsigned; creating the bins
   * here is what signs it off.
   *
   * They are flagged `is_system_default` so they are not mistaken for shelving somebody laid out,
   * and they hang directly off the warehouse rather than off a zone: a receiving dock is a marked
   * area, not a slot on a rack, and `bins` already allows a bin with no parent level.
   *
   * `purpose` is a routing hint and NEVER an eligibility input — a `quality_hold` bin does not
   * make its contents rejected. `stock_positions.quality_state` decides that alone, or moving a
   * carton would become a quality decision no inspector made.
   */
  createWarehouse: async (values: NewWarehouse): Promise<WarehouseRow> =>
    db.transaction(async (tx) => {
      const warehouseCode = await allocateOrgCode(tx, values.orgId, 'warehouse');
      const [warehouse] = await tx.orm
        .insert(warehouses)
        .values({
          ...values,
          warehouseCode,
          warehouseCodeKey: orgCodeKey(warehouseCode),
        })
        .returning();

      await createSystemBins(tx, warehouse);
      return warehouse;
    }),

  findWarehouseById: async (
    orgId: string,
    id: string,
  ): Promise<WarehouseWithNames | undefined> => {
    const rows = await db.orm
      .select({
        ...getTableColumns(warehouses),
        managerName: managerUser.fullName,
        createdByName: creatorUser.fullName,
        address: addresses,
      })
      .from(warehouses)
      .leftJoin(
        managerMembership,
        eq(managerMembership.id, warehouses.managerMembershipId),
      )
      .leftJoin(managerUser, eq(managerUser.id, managerMembership.userId))
      .leftJoin(
        creatorMembership,
        eq(creatorMembership.id, warehouses.createdByMembershipId),
      )
      .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
      .leftJoin(addresses, addressJoin(warehouses.orgId, warehouses.addressId))
      .where(and(eq(warehouses.id, id), eq(warehouses.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** A page of the org's buildings, optionally narrowed to one site. */
  listWarehouses: async (
    orgId: string,
    opts: {
      search?: string;
      status?: WarehouseStatus;
      plantId?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: WarehouseWithNames[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;

    const scope = and(
      eq(warehouses.orgId, orgId),
      opts.search
        ? or(
            ilike(warehouses.name, likePattern(opts.search)),
            ilike(warehouses.warehouseCode, likePattern(opts.search)),
          )
        : undefined,
      opts.status ? eq(warehouses.status, opts.status) : undefined,
      opts.plantId ? eq(warehouses.plantId, opts.plantId) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          ...getTableColumns(warehouses),
          managerName: managerUser.fullName,
          createdByName: creatorUser.fullName,
          address: addresses,
        })
        .from(warehouses)
        .leftJoin(
          managerMembership,
          eq(managerMembership.id, warehouses.managerMembershipId),
        )
        .leftJoin(managerUser, eq(managerUser.id, managerMembership.userId))
        .leftJoin(
          creatorMembership,
          eq(creatorMembership.id, warehouses.createdByMembershipId),
        )
        .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
        .leftJoin(addresses, addressJoin(warehouses.orgId, warehouses.addressId))
        .where(scope)
        .orderBy(dir(warehouses.createdAt), dir(warehouses.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(warehouses)
        .where(scope),
    ]);

    return { rows, total };
  },

  updateWarehouse: async (
    orgId: string,
    id: string,
    values: WarehouseEdit,
  ): Promise<WarehouseRow | undefined> => {
    const [warehouse] = await db.orm
      .update(warehouses)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(warehouses.id, id), eq(warehouses.orgId, orgId)))
      .returning();
    return warehouse;
  },
});

export type FacilitiesRepository = ReturnType<typeof createFacilitiesRepository>;
