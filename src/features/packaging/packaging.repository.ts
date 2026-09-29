import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import { globalPackagings } from '../../db/schema/index.js';
import type { PackagingRow, QuotePackagingSnapshot } from '../../db/schema/index.js';
import type { PackagingStatus } from '../../shared/constants/constants.js';

/**
 * Packaging data access — the only place this feature touches the `global_packagings` table. The list is
 * platform-wide, so nothing here is scoped by org: who may read and who may write is decided by
 * the route a call arrives through (neutral read, platform write), not by a filter.
 */

/** What the service supplies to create a form. `code` and `symbol` are required — the service
 *  derives both from the name — while `status` is absent by TYPE, so nothing can be created
 *  already retired. */
export type NewPackaging = Omit<
  typeof globalPackagings.$inferInsert,
  'id' | 'createdAt' | 'updatedAt' | 'status'
>;

/** The only fields an edit may touch. `code` is absent by type: it is the value other rows name. */
export type PackagingEdit = Partial<
  Pick<typeof globalPackagings.$inferInsert, 'name' | 'symbol' | 'description' | 'status'>
>;

/** Which of the list's uniqueness rules a write collided on. */
export type PackagingConflict = 'code' | 'name' | 'symbol';

/**
 * Name WHICH identity a unique violation collided on, or undefined for any other error. All three
 * are reachable from ordinary use: `code` when two names slug alike ('Cut Tape' after 'Cut-tape'),
 * `name` when the same form is entered twice in different case, and `symbol` when a new form
 * prints what another already prints.
 */
export const packagingConflictOf = (err: unknown): PackagingConflict | undefined => {
  const pgError = pgErrorOf(err);
  if (pgError?.code !== UNIQUE_VIOLATION) return undefined;

  switch (pgError.constraint) {
    case 'uq_global_packagings_code':
      return 'code';
    case 'uq_global_packagings_name_lower':
      return 'name';
    case 'uq_global_packagings_symbol_lower':
      return 'symbol';
    default:
      return undefined;
  }
};

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/** What `search` matches: the code, the name or the symbol — whichever the person has in front of
 *  them. */
const searchMatch = (term: string) =>
  or(
    ilike(globalPackagings.name, likePattern(term)),
    ilike(globalPackagings.code, likePattern(term)),
    ilike(globalPackagings.symbol, likePattern(term)),
  );

/**
 * Distributor wording that means a catalogue form but does not spell it that way.
 *
 * Deliberately tiny and literal. A distributor's variation names are marketing, not a taxonomy —
 * "Digi-Reel®" is DigiKey's own reeling service and "Tape & Reel" is the industry phrase for what
 * the catalogue simply calls a Reel. Anything not listed here and not matching a name, code or
 * symbol resolves to NOTHING rather than to a guess: the supplier's original string is kept
 * beside the snapshot, so an unmatched form loses no information, while a wrong match would put
 * the buyer's name on a packaging they did not agree to.
 */
const PROVIDER_ALIASES: Record<string, string> = {
  'tape & reel': 'pkg-reel',
  'tape and reel': 'pkg-reel',
  'digi-reel': 'pkg-reel',
  digireel: 'pkg-reel',
};

/**
 * A supplier's packaging label, reduced to something comparable with the catalogue.
 *
 * Strips the trailing abbreviation distributors append — "Cut Tape (CT)" — and the trademark
 * marks they decorate with, then collapses whitespace and case.
 */
const normaliseLabel = (label: string): string =>
  label
    .toLowerCase()
    .replace(/[®™]/g, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

export const createPackagingRepository = (db: DbClient) => ({
  /**
   * Best-effort resolution of SUPPLIER packaging labels to catalogue forms, keyed by the label
   * exactly as it was given.
   *
   * Used where a price arrives from a provider rather than from a person — component sourcing's
   * distributor offers — so a fetched line can carry the same catalogue snapshot a vendor picks
   * by hand. A label with no confident match is simply absent from the map, which the caller
   * stores as a null snapshot.
   */
  findActiveByProviderLabels: async (
    labels: string[],
  ): Promise<Map<string, QuotePackagingSnapshot>> => {
    const wanted = [...new Set(labels.filter((l) => l.trim() !== ''))];
    if (wanted.length === 0) return new Map();

    const rows = await db.orm
      .select({
        id: globalPackagings.id,
        code: globalPackagings.code,
        name: globalPackagings.name,
        symbol: globalPackagings.symbol,
      })
      .from(globalPackagings)
      .where(eq(globalPackagings.status, 'active'));

    // The catalogue is single digits of rows, so it is read whole and matched in memory rather
    // than turned into a query per label.
    const byKey = new Map<string, QuotePackagingSnapshot>();
    for (const r of rows) {
      const snapshot = { id: r.id, code: r.code, name: r.name };
      for (const key of [r.name, r.code, r.symbol]) {
        if (key) byKey.set(normaliseLabel(key), snapshot);
      }
    }

    const resolved = new Map<string, QuotePackagingSnapshot>();
    for (const label of wanted) {
      const key = normaliseLabel(label);
      // Direct match on name / code / symbol first; only then the alias table. An alias that
      // names a code no longer in the catalogue simply misses, like any other unmatched label.
      const alias = PROVIDER_ALIASES[key];
      const hit = byKey.get(key) ?? (alias ? byKey.get(alias) : undefined);
      if (hit) resolved.set(label, hit);
    }
    return resolved;
  },

  /**
   * The ACTIVE forms behind a set of ids, keyed by id, for freezing onto a quote's cost lines.
   * Same contract and the same reasoning as the UOM catalogue's `findActiveByIds`.
   */
  findActiveByIds: async (
    ids: string[],
  ): Promise<Map<string, QuotePackagingSnapshot>> => {
    if (ids.length === 0) return new Map();
    const rows = await db.orm
      .select({
        id: globalPackagings.id,
        code: globalPackagings.code,
        name: globalPackagings.name,
      })
      .from(globalPackagings)
      .where(
        and(inArray(globalPackagings.id, ids), eq(globalPackagings.status, 'active')),
      );
    return new Map(rows.map((r) => [r.id, r]));
  },

  /** One form by its code. The code is canonical in the column, so the caller normalises first. */
  findByCode: async (code: string): Promise<PackagingRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(globalPackagings)
      .where(eq(globalPackagings.code, code))
      .limit(1);
    return rows[0];
  },

  /**
   * Whether a form already answers to this name or this symbol, case-insensitively — the check a
   * request makes before it is filed, so an org asking for 'reel' is told Reel exists rather than
   * queuing a request staff can only turn down.
   */
  findClash: async (name: string, symbol: string): Promise<PackagingRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(globalPackagings)
      .where(
        or(
          sql`lower(${globalPackagings.name}) = lower(${name})`,
          sql`lower(${globalPackagings.symbol}) = lower(${symbol})`,
        ),
      )
      .limit(1);
    return rows[0];
  },

  list: async (opts: {
    search?: string;
    status?: PackagingStatus;
    sort: 'asc' | 'desc';
    limit: number;
    offset: number;
  }): Promise<{ rows: PackagingRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;

    const scope = and(
      opts.search ? searchMatch(opts.search) : undefined,
      opts.status ? eq(globalPackagings.status, opts.status) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select()
        .from(globalPackagings)
        .where(scope)
        // The code is the unique tiebreaker: names are unique case-insensitively, but Postgres
        // collates 'Box' and 'box' by locale rules, and with offset paging a sort key two rows can
        // compare equal on will skip or repeat a row across pages.
        .orderBy(dir(globalPackagings.name), dir(globalPackagings.code))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(globalPackagings)
        .where(scope),
    ]);

    return { rows, total };
  },

  create: async (values: NewPackaging): Promise<PackagingRow> => {
    const [row] = await db.orm.insert(globalPackagings).values(values).returning();
    return row;
  },

  /** Update a form. Returns undefined when no form has that code, so the caller can 404 without a
   *  prior read. */
  update: async (
    code: string,
    values: PackagingEdit,
  ): Promise<PackagingRow | undefined> => {
    const [row] = await db.orm
      .update(globalPackagings)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(globalPackagings.code, code))
      .returning();
    return row;
  },
});

export type PackagingRepository = ReturnType<typeof createPackagingRepository>;
