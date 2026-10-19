import { and, eq, inArray, isNotNull, notInArray, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { pgErrorOf, UNIQUE_VIOLATION } from '../../db/errors.js';
import {
  distributorCategories,
  materialCategories,
  type DistributorCategoryRow,
  type MaterialCategoryRow,
  type NewDistributorCategoryRow,
} from '../../db/schema/index.js';
import type { OfferProviderSource } from '../../shared/constants/constants.js';

/**
 * Distributor categories data access — the only place `distributor_categories` is queried.
 *
 * Platform-wide data, so nothing here is scoped by org. The tree is shallow (DigiKey goes four
 * levels deep, a Mouser row adds one), so walking it a parent at a time is a handful of reads.
 */

/** Whether an insert lost a race to another lookup recording the same category. */
export const isDistributorCategoryDuplicate = (err: unknown): boolean =>
  pgErrorOf(err)?.code === UNIQUE_VIOLATION;

/** Deepest the tree can be; a guard against a cycle written by hand, not a real limit. */
const MAX_DEPTH = 10;

export const createDistributorCategoriesRepository = (db: DbClient) => ({
  listAll: async (): Promise<DistributorCategoryRow[]> =>
    db.orm.select().from(distributorCategories),

  findById: async (id: string): Promise<DistributorCategoryRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(distributorCategories)
      .where(eq(distributorCategories.id, id))
      .limit(1);
    return rows[0];
  },

  findByExternalId: async (
    source: OfferProviderSource,
    externalId: string,
  ): Promise<DistributorCategoryRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(distributorCategories)
      .where(
        and(
          eq(distributorCategories.source, source),
          eq(distributorCategories.externalId, externalId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** A Mouser category by name, ignoring case — Mouser has no ids. */
  findMouserByName: async (name: string): Promise<DistributorCategoryRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(distributorCategories)
      .where(
        and(
          eq(distributorCategories.source, 'mouser'),
          eq(sql`lower(${distributorCategories.name})`, name.toLowerCase()),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * DigiKey rows with exactly this name, ignoring case. More than one means the name is ambiguous
   * ("Accessories"), and the caller must not pick between them.
   */
  findDigikeyByName: async (name: string): Promise<DistributorCategoryRow[]> =>
    db.orm
      .select()
      .from(distributorCategories)
      .where(
        and(
          eq(distributorCategories.source, 'digikey'),
          eq(sql`lower(${distributorCategories.name})`, name.toLowerCase()),
        ),
      )
      .limit(2),

  insert: async (values: NewDistributorCategoryRow): Promise<DistributorCategoryRow> => {
    const [row] = await db.orm.insert(distributorCategories).values(values).returning();
    return row!;
  },

  insertMany: async (
    values: NewDistributorCategoryRow[],
  ): Promise<DistributorCategoryRow[]> =>
    values.length === 0
      ? []
      : db.orm.insert(distributorCategories).values(values).returning(),

  update: async (
    id: string,
    values: Partial<
      Pick<
        NewDistributorCategoryRow,
        'name' | 'parentId' | 'materialCategoryId' | 'needsReview'
      >
    >,
  ): Promise<void> => {
    await db.orm
      .update(distributorCategories)
      .set(values)
      .where(eq(distributorCategories.id, id));
  },

  /** Removes the mapping from every row not in `keepIds`, so the seed file stays the one truth. */
  clearMappingsExcept: async (keepIds: string[]): Promise<number> => {
    const cleared = await db.orm
      .update(distributorCategories)
      .set({ materialCategoryId: null })
      .where(
        and(
          isNotNull(distributorCategories.materialCategoryId),
          keepIds.length ? notInArray(distributorCategories.id, keepIds) : undefined,
        ),
      )
      .returning({ id: distributorCategories.id });
    return cleared.length;
  },

  /**
   * The row and its ancestors, nearest first. What a resolve walks: the first one carrying a
   * mapping decides.
   */
  ancestry: async (id: string): Promise<DistributorCategoryRow[]> => {
    const chain: DistributorCategoryRow[] = [];
    let nextId: string | null = id;
    while (nextId && chain.length < MAX_DEPTH) {
      const rows: DistributorCategoryRow[] = await db.orm
        .select()
        .from(distributorCategories)
        .where(eq(distributorCategories.id, nextId))
        .limit(1);
      const row = rows[0];
      if (!row) break;
      chain.push(row);
      nextId = row.parentId;
    }
    return chain;
  },

  /**
   * Several rows and all their ancestors at once, by id: one query per level of the tree rather
   * than one per row per level, for a screen that resolves a whole BOM's parts on every poll.
   */
  withAncestors: async (ids: string[]): Promise<Map<string, DistributorCategoryRow>> => {
    const byId = new Map<string, DistributorCategoryRow>();
    let wanted = [...new Set(ids)];
    for (let depth = 0; wanted.length > 0 && depth < MAX_DEPTH; depth += 1) {
      const rows: DistributorCategoryRow[] = await db.orm
        .select()
        .from(distributorCategories)
        .where(inArray(distributorCategories.id, wanted));
      for (const row of rows) byId.set(row.id, row);
      wanted = [
        ...new Set(
          rows
            .map((row) => row.parentId)
            .filter((id): id is string => id !== null && !byId.has(id)),
        ),
      ];
    }
    return byId;
  },

  /** Material categories by id. */
  findMaterialCategories: async (ids: string[]): Promise<MaterialCategoryRow[]> => {
    if (ids.length === 0) return [];
    return db.orm
      .select()
      .from(materialCategories)
      .where(inArray(materialCategories.id, [...new Set(ids)]));
  },

  /** Shared material categories by code, for the seed to point the mapping at. */
  sharedMaterialCategoriesByCode: async (
    codes: string[],
  ): Promise<Map<string, MaterialCategoryRow>> => {
    if (codes.length === 0) return new Map();
    const rows = await db.orm
      .select()
      .from(materialCategories)
      .where(
        and(
          sql`${materialCategories.orgId} IS NULL`,
          inArray(
            sql`lower(${materialCategories.code})`,
            codes.map((code) => code.toLowerCase()),
          ),
        ),
      );
    return new Map(rows.map((row) => [row.code.toLowerCase(), row]));
  },

  findMaterialCategory: async (id: string): Promise<MaterialCategoryRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(materialCategories)
      .where(eq(materialCategories.id, id))
      .limit(1);
    return rows[0];
  },
});

/**
 * The shared material category a distributor category files under: the nearest row up its chain
 * that carries a mapping decides. Undefined when nothing up the chain is mapped.
 *
 * A free function as well as the service's `resolve`, so a repository that files a part inside
 * its own transaction (an arrival at IQC) can resolve without reaching up into a service.
 */
export const mappedMaterialCategory = async (
  repo: Pick<DistributorCategoriesRepository, 'ancestry' | 'findMaterialCategory'>,
  distributorCategoryId: string,
): Promise<MaterialCategoryRow | undefined> => {
  const chain = await repo.ancestry(distributorCategoryId);
  const mapped = chain.find((row) => row.materialCategoryId);
  if (!mapped?.materialCategoryId) return undefined;
  return repo.findMaterialCategory(mapped.materialCategoryId);
};

export type DistributorCategoriesRepository = ReturnType<
  typeof createDistributorCategoriesRepository
>;
