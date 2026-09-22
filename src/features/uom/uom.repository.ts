import { and, asc, desc, eq, getTableColumns, ilike, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import { memberships, uoms, users } from '../../db/schema/index.js';
import type { UomRow } from '../../db/schema/index.js';
import type { UomCategory, UomStatus } from '../../shared/constants/constants.js';

/**
 * UOM data access — the only place this feature touches the DB. Every read is scoped by `org_id`:
 * a unit belongs to the company that defined it, so another org's master must be unreachable from
 * here rather than merely unlinked in the UI.
 */

/**
 * A unit with its creator resolved to a name, because the API reports a creator as `{ id, name }`
 * and an id alone would make a client fetch a member per row to render the table. The join is LEFT
 * and the name independently nullable: the membership FK is set-null, so the unit outlives the
 * person, and a membership can outlive the user having set a full name.
 */
export type UomWithNames = UomRow & { createdByName: string | null };

/**
 * What the service supplies to create a unit. `code` is required — the service derives it from the
 * name — while `status` is absent by TYPE, so a caller cannot create a unit already retired.
 */
export type NewUom = Omit<
  typeof uoms.$inferInsert,
  'id' | 'createdAt' | 'updatedAt' | 'status'
>;

/**
 * The only fields an edit may touch. `code` and `orgId` are absent by type, not merely rejected by
 * Zod: the code is the value other rows point at, and a repository that would happily accept one
 * leaves that guarantee resting on nobody calling it that way.
 */
export type UomEdit = Partial<
  Pick<
    typeof uoms.$inferInsert,
    'name' | 'symbol' | 'category' | 'description' | 'status'
  >
>;

/** Which of the master's uniqueness rules a write collided on. */
export type UomConflict = 'code' | 'name' | 'symbol';

/**
 * Name WHICH identity a unique violation collided on, or undefined for any other error.
 *
 * All three are reachable from ordinary use, which is why they are mapped rather than left to
 * become 500s: `code` fires when two different names slug the same ('Nos.' after 'Nos'), `name`
 * when the same unit is entered twice in different case, and `symbol` when a new unit reuses a
 * symbol already printed against another.
 *
 * The error is unwrapped through `pgErrorOf` because what a failed write throws is Drizzle's
 * wrapper, whose own shape carries neither `code` nor `constraint`.
 */
export const uomConflictOf = (err: unknown): UomConflict | undefined => {
  const pgError = pgErrorOf(err);
  if (pgError?.code !== UNIQUE_VIOLATION) return undefined;

  switch (pgError.constraint) {
    case 'uq_uoms_org_code':
      return 'code';
    case 'uq_uoms_org_name_lower':
      return 'name';
    case 'uq_uoms_org_symbol':
      return 'symbol';
    default:
      return undefined;
  }
};

/**
 * One (status, category) bucket with its size — the grouped rows behind the list's counts. Left as
 * buckets rather than summed here because turning them into the response's summary is shaping,
 * which belongs in the DTO module (`toUomCounts`).
 */
export type UomCountRow = {
  status: UomStatus;
  category: UomCategory;
  count: number;
};

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/**
 * What `search` matches: the code, the name or the symbol — whichever of the three the person has
 * in front of them. Shared by the page and the counts so the two cannot come to disagree about
 * which units a search term covers.
 */
const searchMatch = (term: string) =>
  or(
    ilike(uoms.name, likePattern(term)),
    ilike(uoms.code, likePattern(term)),
    ilike(uoms.symbol, likePattern(term)),
  );

const creatorMembership = alias(memberships, 'creator_membership');
const creatorUser = alias(users, 'creator_user');

export const createUomRepository = (db: DbClient) => ({
  /** One unit by its code, within the org. The code is canonical in the column, so the caller
   *  normalises first. */
  findByCode: async (orgId: string, code: string): Promise<UomWithNames | undefined> => {
    const rows = await db.orm
      .select({ ...getTableColumns(uoms), createdByName: creatorUser.fullName })
      .from(uoms)
      .leftJoin(creatorMembership, eq(creatorMembership.id, uoms.createdByMembershipId))
      .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
      .where(and(eq(uoms.orgId, orgId), eq(uoms.code, code)))
      .limit(1);
    return rows[0];
  },

  /** A page of the org's master, ordered by name — see listUomsQuerySchema for why not by date. */
  list: async (
    orgId: string,
    opts: {
      search?: string;
      category?: UomCategory;
      status?: UomStatus;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: UomWithNames[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;

    const scope = and(
      eq(uoms.orgId, orgId),
      opts.search ? searchMatch(opts.search) : undefined,
      opts.category ? eq(uoms.category, opts.category) : undefined,
      opts.status ? eq(uoms.status, opts.status) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({ ...getTableColumns(uoms), createdByName: creatorUser.fullName })
        .from(uoms)
        .leftJoin(creatorMembership, eq(creatorMembership.id, uoms.createdByMembershipId))
        .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
        .where(scope)
        // The code is the unique tiebreaker: names are unique per org case-insensitively, but
        // Postgres collates 'Nos' and 'nos' by locale rules, and with offset paging a sort key two
        // rows can compare equal on will skip or repeat a row across pages.
        .orderBy(dir(uoms.name), dir(uoms.code))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(uoms)
        .where(scope),
    ]);

    return { rows, total };
  },

  /**
   * How the org's master divides by status and by category, in one grouped pass.
   *
   * Scoped by `search` but deliberately NOT by the `status` or `category` filters: these counts are
   * what a screen labels those very filters with, so narrowing them by the current selection would
   * leave each control reporting only the choice already made — and no way to see that three
   * disabled units exist. `search` does apply, because it is the subject the person asked about.
   *
   * Both axes are grouped together rather than counted by two queries: there are at most
   * statuses x categories buckets, and every number the response carries — the status tallies and
   * the count of distinct categories alike — is derivable from the same ones, so a second query
   * would read the table again to learn what this one already knows.
   */
  countsByGroup: async (
    orgId: string,
    opts: { search?: string },
  ): Promise<UomCountRow[]> =>
    db.orm
      .select({
        status: uoms.status,
        category: uoms.category,
        count: sql<number>`count(*)::int`,
      })
      .from(uoms)
      .where(
        and(eq(uoms.orgId, orgId), opts.search ? searchMatch(opts.search) : undefined),
      )
      .groupBy(uoms.status, uoms.category),

  create: async (values: NewUom): Promise<UomRow> => {
    const [uom] = await db.orm.insert(uoms).values(values).returning();
    return uom;
  },

  /** Update a unit within its org. Returns undefined when the org holds no such code, so the
   *  caller can 404 without a prior read. */
  update: async (
    orgId: string,
    code: string,
    values: UomEdit,
  ): Promise<UomRow | undefined> => {
    const [uom] = await db.orm
      .update(uoms)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(uoms.orgId, orgId), eq(uoms.code, code)))
      .returning();
    return uom;
  },
});

export type UomRepository = ReturnType<typeof createUomRepository>;
