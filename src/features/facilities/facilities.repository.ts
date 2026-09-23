import { and, asc, desc, eq, getTableColumns, ilike, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import {
  addresses,
  memberships,
  plants,
  users,
  warehouses,
} from '../../db/schema/index.js';
import type { AddressRow, PlantRow, WarehouseRow } from '../../db/schema/index.js';
import type { PlantStatus, WarehouseStatus } from '../../shared/constants/constants.js';
import { allocateOrgCode, orgCodeKey } from './org-code.repository.js';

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

  /** Create a site, allocating its code in the same transaction (see allocateOrgCode). */
  createPlant: async (values: NewPlant): Promise<PlantRow> =>
    db.transaction(async (tx) => {
      const plantCode = await allocateOrgCode(tx, values.orgId, 'plant');
      const [plant] = await tx.orm
        .insert(plants)
        .values({ ...values, plantCode, plantCodeKey: orgCodeKey(plantCode) })
        .returning();
      return plant;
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
