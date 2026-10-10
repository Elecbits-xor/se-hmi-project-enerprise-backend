import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import { globalMslLevels } from '../../db/schema/index.js';
import type { GlobalMslLevelRow } from '../../db/schema/index.js';
import type { QuoteMslSnapshot } from '../../db/schema/msl.js';
import type { MslLevelStatus } from '../../shared/constants/constants.js';

/**
 * MSL data access — the only place this feature touches `global_msl_levels`. The list is
 * platform-wide, so nothing here is scoped by org: who may read and who may write is decided by
 * the route a call arrives through (neutral read, platform write).
 */

/** What the service supplies to create a level. `status` is absent by TYPE — a level cannot be
 *  created already withdrawn. */
export type NewMslLevel = Omit<
  typeof globalMslLevels.$inferInsert,
  'id' | 'createdAt' | 'updatedAt' | 'status'
>;

/** The only fields an edit may touch. `code` and `name` are absent by type: components resolve
 *  through the code, and the code is derived from the name. */
export type MslLevelEdit = Partial<
  Pick<typeof globalMslLevels.$inferInsert, 'floorLife' | 'description' | 'status'>
>;

/** Which of the list's uniqueness rules a write collided on. */
export type MslLevelConflict = 'code' | 'name';

/**
 * Name WHICH identity a unique violation collided on, or undefined for any other error. The code
 * is derived from the name, so both fire on the same mistake — adding a level that already exists.
 */
export const mslLevelConflictOf = (err: unknown): MslLevelConflict | undefined => {
  const pgError = pgErrorOf(err);
  if (pgError?.code !== UNIQUE_VIOLATION) return undefined;

  switch (pgError.constraint) {
    case 'uq_global_msl_levels_code':
      return 'code';
    case 'uq_global_msl_levels_name_lower':
      return 'name';
    default:
      return undefined;
  }
};

export const createMslRepository = (db: DbClient) => ({
  /** One level by its code — what a component resolves through, and what the writes address. */
  findByCode: async (code: string): Promise<GlobalMslLevelRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(globalMslLevels)
      .where(eq(globalMslLevels.code, code))
      .limit(1);
    return rows[0];
  },

  /**
   * Snapshots for a quote write, keyed by code. ACTIVE levels only — the same contract as the
   * packaging catalogue's `findActiveByIds`: an unknown or withdrawn code yields no snapshot, so
   * the write still lands with no MSL rather than failing the whole batch.
   */
  findActiveByCodes: async (codes: string[]): Promise<Map<string, QuoteMslSnapshot>> => {
    if (codes.length === 0) return new Map();
    const rows = await db.orm
      .select({
        id: globalMslLevels.id,
        code: globalMslLevels.code,
        name: globalMslLevels.name,
      })
      .from(globalMslLevels)
      .where(
        and(inArray(globalMslLevels.code, codes), eq(globalMslLevels.status, 'active')),
      );
    return new Map(rows.map((r) => [r.code, r]));
  },

  /**
   * Every level, keyed by code — what the enrichment worker and the backfill read once and then
   * resolve a whole run against, rather than a query per component.
   */
  findAllByCode: async (): Promise<Map<string, GlobalMslLevelRow>> => {
    const rows = await db.orm.select().from(globalMslLevels);
    return new Map(rows.map((row) => [row.code, row]));
  },

  list: async (opts: {
    status?: MslLevelStatus;
    limit: number;
    offset: number;
  }): Promise<{ rows: GlobalMslLevelRow[]; total: number }> => {
    const scope = and(opts.status ? eq(globalMslLevels.status, opts.status) : undefined);

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select()
        .from(globalMslLevels)
        .where(scope)
        // By CODE, not by name: `msl-1` … `msl-6` is the order the standard lists them in and the
        // order a person expects to read them, and the code sorts that way already.
        .orderBy(asc(globalMslLevels.code))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(globalMslLevels)
        .where(scope),
    ]);

    return { rows, total };
  },

  create: async (values: NewMslLevel): Promise<GlobalMslLevelRow> => {
    const [row] = await db.orm.insert(globalMslLevels).values(values).returning();
    return row;
  },

  /** Update a level. Returns undefined when no level has that code, so the caller can 404 without
   *  a prior read. */
  update: async (
    code: string,
    values: MslLevelEdit,
  ): Promise<GlobalMslLevelRow | undefined> => {
    const [row] = await db.orm
      .update(globalMslLevels)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(globalMslLevels.code, code))
      .returning();
    return row;
  },
});

export type MslRepository = ReturnType<typeof createMslRepository>;
