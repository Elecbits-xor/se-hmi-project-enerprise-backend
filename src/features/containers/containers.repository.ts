import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  ilike,
  isNotNull,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import { CHECK_VIOLATION, UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import {
  bins,
  containers,
  memberships,
  globalPackagings,
  globalUoms,
  users,
} from '../../db/schema/index.js';
import type { ContainerRow } from '../../db/schema/index.js';
import type {
  ContainerStatus,
  PackagingStatus,
  StorageLocationStatus,
  UomStatus,
} from '../../shared/constants/constants.js';
import { allocateOrgCode, orgCodeKey } from '../org-codes/org-code.repository.js';

/**
 * Container data access — the only place a container query is built.
 *
 * `allocateOrgCode` is reused from `org-codes` rather than reimplemented: a carrier's code comes
 * out of the SAME per-org series machinery the grid levels and the commercial documents use
 * (`org_code_sequences`), and it takes the transaction so a rollback releases the number instead
 * of leaving a gap.
 */

/**
 * A container row with everything a response needs resolved in one read: the creator's name, the
 * form it is (a `global_packagings` row), the bin it is parked in, and the unit its capacity is measured
 * in. Flat rather than nested because that is what a `select` returns; the DTO is what assembles
 * the objects.
 *
 * The packaging columns are NOT nullable, unlike the bin's and the unit's: `container_type_id` is
 * NOT NULL behind a foreign key, so the form is joined with an inner join and always resolves.
 */
export type ContainerWithRefs = ContainerRow & {
  createdByName: string | null;
  packagingCode: string;
  packagingName: string;
  packagingSymbol: string;
  binCode: string | null;
  binName: string | null;
  binWarehouseId: string | null;
  uomCode: string | null;
  uomSymbol: string | null;
};

/** The minimum the service needs of a bin a carrier is being parked in. */
export type BinRef = { id: string; status: StorageLocationStatus };

/** The minimum the service needs of the unit a capacity is stated in. */
export type UomRef = { id: string; status: UomStatus };

/** The minimum the service needs of the form a carrier is. */
export type PackagingRef = { id: string; status: PackagingStatus };

/**
 * What the service supplies to create a container. Both code columns are absent because they are
 * allocated inside the create transaction, and `status` because it starts at the column default —
 * a caller cannot register a carrier that is already out of service.
 */
export type NewContainer = Omit<
  typeof containers.$inferInsert,
  'id' | 'createdAt' | 'updatedAt' | 'status' | 'containerCode' | 'containerCodeKey'
>;

/** The fields an edit may touch. The code columns and `orgId` are absent by TYPE, not merely
 *  rejected by Zod: a repository that would accept them leaves that guarantee resting on
 *  nobody calling it that way. */
export type ContainerEdit = Partial<
  Pick<
    typeof containers.$inferInsert,
    | 'containerTypeId'
    | 'name'
    | 'currentBinId'
    | 'capacityQuantity'
    | 'capacityUomId'
    | 'isEsdProtected'
    | 'allowsMixedItems'
    | 'note'
    | 'status'
  >
>;

/** Which rule the database rejected a container write on. */
export type ContainerConflict = 'containerCode' | 'capacityPair';

/**
 * Name WHICH rule a write broke, or undefined for any other error.
 *
 * The code collision is unreachable in normal operation — codes come from a counter that only
 * moves forward — and is kept for the case that WOULD collide: a counter rewound by a restore.
 * The capacity check is genuinely reachable, because an update can send one half of the pair
 * against the other half already in the row, which no request schema can see.
 *
 * Unwrapped through `pgErrorOf` rather than read directly: what a failed write throws is
 * Drizzle's wrapper, whose own shape carries neither `code` nor `constraint`.
 */
export const containerConflictOf = (err: unknown): ContainerConflict | undefined => {
  const pgError = pgErrorOf(err);
  if (!pgError) return undefined;

  if (
    pgError.code === UNIQUE_VIOLATION &&
    pgError.constraint === 'uq_containers_org_code'
  ) {
    return 'containerCode';
  }
  if (
    pgError.code === CHECK_VIOLATION &&
    pgError.constraint === 'containers_capacity_chk'
  ) {
    return 'capacityPair';
  }

  return undefined;
};

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/**
 * The creator is joined twice over (membership → user), so it gets aliases: without them a future
 * second membership join on the same query would resolve both people to the same row.
 */
const creatorMembership = alias(memberships, 'creator_membership');
const creatorUser = alias(users, 'creator_user');

/** The joined columns every read that becomes a response carries. */
const containerSelection = {
  ...getTableColumns(containers),
  createdByName: creatorUser.fullName,
  packagingCode: globalPackagings.code,
  packagingName: globalPackagings.name,
  packagingSymbol: globalPackagings.symbol,
  binCode: bins.binCode,
  binName: bins.name,
  binWarehouseId: bins.warehouseId,
  uomCode: globalUoms.code,
  uomSymbol: globalUoms.symbol,
};

export const createContainerRepository = (db: DbClient) => ({
  /**
   * The bin a carrier is being parked in. Read here rather than through the storage repository
   * because this is the only fact containers need of it — that it is this org's and still in
   * service — and a check before an insert should not be a joined read of a row the response
   * will never carry.
   */
  findBinRef: async (orgId: string, id: string): Promise<BinRef | undefined> => {
    const rows = await db.orm
      .select({ id: bins.id, status: bins.status })
      .from(bins)
      .where(and(eq(bins.id, id), eq(bins.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /**
   * The unit a capacity is stated in. NOT scoped by org: `global_uoms` is platform-wide, so every
   * organization reads the same rows (see db/schema/uom.ts) — scoping it here would find nothing.
   */
  findUomRef: async (id: string): Promise<UomRef | undefined> => {
    const rows = await db.orm
      .select({ id: globalUoms.id, status: globalUoms.status })
      .from(globalUoms)
      .where(eq(globalUoms.id, id))
      .limit(1);
    return rows[0];
  },

  /**
   * The form a carrier is. Not org-scoped either, and for the same reason: `global_packagings` is one
   * platform-wide list written only by the platform, so there is no per-org row to find.
   */
  findPackagingRef: async (id: string): Promise<PackagingRef | undefined> => {
    const rows = await db.orm
      .select({ id: globalPackagings.id, status: globalPackagings.status })
      .from(globalPackagings)
      .where(eq(globalPackagings.id, id))
      .limit(1);
    return rows[0];
  },

  createContainer: async (values: NewContainer): Promise<ContainerRow> =>
    db.transaction(async (tx) => {
      const containerCode = await allocateOrgCode(tx, values.orgId, 'container');
      const [container] = await tx.orm
        .insert(containers)
        .values({
          ...values,
          containerCode,
          containerCodeKey: orgCodeKey(containerCode),
        })
        .returning();
      return container;
    }),

  findContainerById: async (
    orgId: string,
    id: string,
  ): Promise<ContainerWithRefs | undefined> => {
    const rows = await db.orm
      .select(containerSelection)
      .from(containers)
      .leftJoin(
        creatorMembership,
        eq(creatorMembership.id, containers.createdByMembershipId),
      )
      .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
      // INNER, unlike its neighbours: the form is NOT NULL behind a foreign key, so a container
      // without one cannot exist and a left join would only widen the response type for a row the
      // database refuses to hold.
      .innerJoin(globalPackagings, eq(globalPackagings.id, containers.containerTypeId))
      .leftJoin(bins, eq(bins.id, containers.currentBinId))
      .leftJoin(globalUoms, eq(globalUoms.id, containers.capacityUomId))
      .where(and(eq(containers.id, id), eq(containers.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  listContainers: async (
    orgId: string,
    opts: {
      search?: string;
      status?: ContainerStatus;
      containerTypeId?: string;
      currentBinId?: string;
      warehouseId?: string;
      unassigned?: boolean;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: ContainerWithRefs[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const scope = and(
      eq(containers.orgId, orgId),
      opts.search
        ? or(
            ilike(containers.containerCode, likePattern(opts.search)),
            ilike(containers.name, likePattern(opts.search)),
          )
        : undefined,
      opts.status ? eq(containers.status, opts.status) : undefined,
      opts.containerTypeId
        ? eq(containers.containerTypeId, opts.containerTypeId)
        : undefined,
      opts.currentBinId ? eq(containers.currentBinId, opts.currentBinId) : undefined,
      // Resolved through the joined bin, since a container carries no warehouse of its own. The
      // join is a LEFT one, so this filter also excludes carriers with no location — which is the
      // right answer to "what is in this building".
      opts.warehouseId ? eq(bins.warehouseId, opts.warehouseId) : undefined,
      opts.unassigned === undefined
        ? undefined
        : opts.unassigned
          ? isNull(containers.currentBinId)
          : isNotNull(containers.currentBinId),
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select(containerSelection)
        .from(containers)
        .leftJoin(
          creatorMembership,
          eq(creatorMembership.id, containers.createdByMembershipId),
        )
        .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
        .innerJoin(globalPackagings, eq(globalPackagings.id, containers.containerTypeId))
        .leftJoin(bins, eq(bins.id, containers.currentBinId))
        .leftJoin(globalUoms, eq(globalUoms.id, containers.capacityUomId))
        .where(scope)
        // id is the unique tiebreaker: created_at ties when a pack of trays is registered in one
        // go, and with offset paging a non-unique sort key can skip or repeat rows between pages.
        .orderBy(dir(containers.createdAt), dir(containers.id))
        .limit(opts.limit)
        .offset(opts.offset),
      // The bin join is repeated here even when nothing filters on it: the count has to be taken
      // over exactly the same rows the page came from, and a LEFT join adds none. The page's inner
      // join on the form is NOT repeated, because it removes none either — `container_type_id` is
      // NOT NULL behind a foreign key, so every container has exactly one matching form row.
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(containers)
        .leftJoin(bins, eq(bins.id, containers.currentBinId))
        .where(scope),
    ]);

    return { rows, total };
  },

  updateContainer: async (
    orgId: string,
    id: string,
    values: ContainerEdit,
  ): Promise<ContainerRow | undefined> => {
    const [container] = await db.orm
      .update(containers)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(containers.id, id), eq(containers.orgId, orgId)))
      .returning();
    return container;
  },
});

export type ContainerRepository = ReturnType<typeof createContainerRepository>;
