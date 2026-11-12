import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import { globalUoms } from '../../db/schema/index.js';
import type { QuoteUomSnapshot, UomRow } from '../../db/schema/index.js';
import type { UomCategory, UomStatus } from '../../shared/constants/constants.js';

/**
 * UOM data access — the only place this feature touches the `global_uoms` table. The list is
 * platform-wide, so nothing here is scoped by org: who may read and who may write is decided by
 * the route a call arrives through (neutral read, platform write), not by a filter.
 */

/**
 * What the service supplies to create a unit. `code` is required — the service derives it from the
 * name — while `status` is absent by TYPE, so a caller cannot create a unit already retired.
 */
export type NewUom = Omit<
  typeof globalUoms.$inferInsert,
  'id' | 'createdAt' | 'updatedAt' | 'status'
>;

/**
 * The only fields an edit may touch. `code` and `category` are absent by type, not merely rejected
 * by Zod: the code is the value other rows name, and a category change would re-file every quantity
 * already recorded in the unit — a repository that would happily accept either leaves those
 * guarantees resting on nobody calling it that way.
 */
export type UomEdit = Partial<
  Pick<typeof globalUoms.$inferInsert, 'name' | 'symbol' | 'description' | 'status'>
>;

/** Which of the list's uniqueness rules a write collided on. */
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
    case 'uq_global_uoms_code':
      return 'code';
    case 'uq_global_uoms_name_lower':
      return 'name';
    case 'uq_global_uoms_symbol':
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
    ilike(globalUoms.name, likePattern(term)),
    ilike(globalUoms.code, likePattern(term)),
    ilike(globalUoms.symbol, likePattern(term)),
  );

export const createUomRepository = (db: DbClient) => ({
  /**
   * The ACTIVE units behind a set of ids, keyed by id, for freezing onto a quote's cost lines.
   *
   * Only active rows come back, so a retired unit reads as missing and the quoting service can
   * refuse the save rather than snapshotting something the catalogue has withdrawn. One query
   * however many lines are being priced — a 100-line offer must not become 100 round trips.
   *
   * It returns the snapshot shape rather than the whole row because that is what a quote stores:
   * handing back a `UomRow` would invite a caller to freeze `status` or `updatedAt` into a
   * commercial document, where they would be a lie the moment the catalogue moved on.
   */
  findActiveByIds: async (ids: string[]): Promise<Map<string, QuoteUomSnapshot>> => {
    if (ids.length === 0) return new Map();
    const rows = await db.orm
      .select({
        id: globalUoms.id,
        code: globalUoms.code,
        name: globalUoms.name,
        symbol: globalUoms.symbol,
        category: globalUoms.category,
      })
      .from(globalUoms)
      .where(and(inArray(globalUoms.id, ids), eq(globalUoms.status, 'active')));
    return new Map(rows.map((r) => [r.id, r]));
  },

  /**
   * The ACTIVE unit behind one CODE, as the snapshot a line freezes.
   *
   * By code rather than by id because the unit anything falls back to is named by a code the
   * seed fixes, while its id is whatever the row happened to be created with — a default keyed
   * on an id would be a different constant in every environment.
   *
   * Snapshot-shaped, and active-only, for the same reasons as `findActiveByIds` above: a
   * retired unit reads as missing so the caller refuses rather than freezing a withdrawn row,
   * and `status`/`updatedAt` must not travel into a commercial document.
   */
  findActiveSnapshotByCode: async (
    code: string,
  ): Promise<QuoteUomSnapshot | undefined> => {
    const rows = await db.orm
      .select({
        id: globalUoms.id,
        code: globalUoms.code,
        name: globalUoms.name,
        symbol: globalUoms.symbol,
        category: globalUoms.category,
      })
      .from(globalUoms)
      .where(and(eq(globalUoms.code, code), eq(globalUoms.status, 'active')))
      .limit(1);
    return rows[0];
  },

  /** One unit by its code. The code is canonical in the column, so the caller normalises first. */
  findByCode: async (code: string): Promise<UomRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(globalUoms)
      .where(eq(globalUoms.code, code))
      .limit(1);
    return rows[0];
  },

  /**
   * Whether a unit already answers to this name (case-insensitively) or this exact symbol — the
   * check a request makes before it is filed, so an org asking for 'reel' is told Reel exists
   * rather than queuing a request staff can only turn down.
   */
  findClash: async (name: string, symbol: string): Promise<UomRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(globalUoms)
      .where(
        or(
          sql`lower(${globalUoms.name}) = lower(${name})`,
          eq(globalUoms.symbol, symbol),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** A page of the list, ordered by name — see listUomsQuerySchema for why not by date. */
  list: async (opts: {
    search?: string;
    category?: UomCategory;
    status?: UomStatus;
    sort: 'asc' | 'desc';
    limit: number;
    offset: number;
  }): Promise<{ rows: UomRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;

    const scope = and(
      opts.search ? searchMatch(opts.search) : undefined,
      opts.category ? eq(globalUoms.category, opts.category) : undefined,
      opts.status ? eq(globalUoms.status, opts.status) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select()
        .from(globalUoms)
        .where(scope)
        // The code is the unique tiebreaker: names are unique case-insensitively, but Postgres
        // collates 'Nos' and 'nos' by locale rules, and with offset paging a sort key two rows can
        // compare equal on will skip or repeat a row across pages.
        .orderBy(dir(globalUoms.name), dir(globalUoms.code))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(globalUoms)
        .where(scope),
    ]);

    return { rows, total };
  },

  /**
   * How the list divides by status and by category, in one grouped pass.
   *
   * Scoped by `search` (and, for the neutral list, by the status that list is fixed to) but NOT by
   * the `category` or `status` FILTERS: these counts are what a screen labels those very filters
   * with, so narrowing them by the current selection would leave each control reporting only the
   * choice already made.
   *
   * Both axes are grouped together rather than counted by two queries: every number the response
   * carries — the status tallies and the count of distinct categories alike — is derivable from
   * the same buckets.
   */
  countsByGroup: async (opts: {
    search?: string;
    status?: UomStatus;
  }): Promise<UomCountRow[]> =>
    db.orm
      .select({
        status: globalUoms.status,
        category: globalUoms.category,
        count: sql<number>`count(*)::int`,
      })
      .from(globalUoms)
      .where(
        and(
          opts.search ? searchMatch(opts.search) : undefined,
          opts.status ? eq(globalUoms.status, opts.status) : undefined,
        ),
      )
      .groupBy(globalUoms.status, globalUoms.category),

  create: async (values: NewUom): Promise<UomRow> => {
    const [uom] = await db.orm.insert(globalUoms).values(values).returning();
    return uom;
  },

  /** Update a unit. Returns undefined when no unit has that code, so the caller can 404 without a
   *  prior read. */
  update: async (code: string, values: UomEdit): Promise<UomRow | undefined> => {
    const [uom] = await db.orm
      .update(globalUoms)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(globalUoms.code, code))
      .returning();
    return uom;
  },
});

export type UomRepository = ReturnType<typeof createUomRepository>;
