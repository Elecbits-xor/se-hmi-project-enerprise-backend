import { and, asc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { pgErrorOf, UNIQUE_VIOLATION } from '../../db/errors.js';
import {
  materialCategories,
  type MaterialCategoryRow,
  type NewMaterialCategoryRow,
} from '../../db/schema/index.js';
import {
  MATERIAL_CATEGORY_FALLBACK_CODE,
  type MaterialCategoryStatus,
  type MaterialItemType,
} from '../../shared/constants/constants.js';
import type { SharedMaterialCategory } from './material-categories.defaults.js';

/**
 * Material categories data access — the only place `material_categories` is queried.
 *
 * An org SEES the shared defaults (no `org_id`) plus its own rows, and CHANGES only its own: every
 * write is scoped by `org_id`, so a shared row or another org's row is never reachable by update.
 */

/**
 * Which unique rule a failed write broke, so the service can answer 409 with the field that clashed.
 * Kept here so constraint names never leave the repository.
 */
export const materialCategoryConflictOf = (err: unknown): 'code' | 'name' | undefined => {
  const pgError = pgErrorOf(err);
  if (pgError?.code !== UNIQUE_VIOLATION) return undefined;
  if (pgError.constraint === 'uq_material_categories_org_code_lower') return 'code';
  if (pgError.constraint === 'uq_material_categories_org_name_lower') return 'name';
  return undefined;
};

export type MaterialCategoryEdit = Partial<
  Pick<NewMaterialCategoryRow, 'name' | 'description' | 'status'>
>;

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/** The rows one org can see: the shared defaults and its own. */
const visibleTo = (orgId: string) =>
  or(isNull(materialCategories.orgId), eq(materialCategories.orgId, orgId));

export const createMaterialCategoriesRepository = (db: DbClient) => ({
  /**
   * The org's categories, by name, with the fallback category last: it is the answer when nothing
   * else fits, so it should be the last thing a person reads in a list, not filed under O.
   */
  list: async (
    orgId: string,
    filters: {
      status?: MaterialCategoryStatus;
      itemType?: MaterialItemType;
      search?: string;
    },
  ): Promise<MaterialCategoryRow[]> =>
    db.orm
      .select()
      .from(materialCategories)
      .where(
        and(
          visibleTo(orgId),
          filters.status ? eq(materialCategories.status, filters.status) : undefined,
          filters.itemType
            ? eq(materialCategories.itemType, filters.itemType)
            : undefined,
          filters.search
            ? or(
                ilike(materialCategories.code, likePattern(filters.search)),
                ilike(materialCategories.name, likePattern(filters.search)),
              )
            : undefined,
        ),
      )
      .orderBy(
        sql`lower(${materialCategories.code}) = lower(${MATERIAL_CATEGORY_FALLBACK_CODE})`,
        asc(sql`lower(${materialCategories.name})`),
      ),

  /** One category the org can see — a shared default or its own. */
  findVisibleById: async (
    orgId: string,
    id: string,
  ): Promise<MaterialCategoryRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(materialCategories)
      .where(and(eq(materialCategories.id, id), visibleTo(orgId)))
      .limit(1);
    return rows[0];
  },

  /** One category the org can see, by its code (case-insensitive). */
  findVisibleByCode: async (
    orgId: string,
    code: string,
  ): Promise<MaterialCategoryRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(materialCategories)
      .where(
        and(
          visibleTo(orgId),
          eq(sql`lower(${materialCategories.code})`, code.toLowerCase()),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * A shared default with this code or this name, if any. An org may not add its own `Res`: the
   * index cannot see across the two kinds of row, so the service asks here before it inserts.
   */
  findSharedClash: async (
    code: string,
    name: string,
  ): Promise<MaterialCategoryRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(materialCategories)
      .where(
        and(
          isNull(materialCategories.orgId),
          or(
            eq(sql`lower(${materialCategories.code})`, code.toLowerCase()),
            eq(sql`lower(${materialCategories.name})`, name.toLowerCase()),
          ),
        ),
      )
      .limit(1);
    return rows[0];
  },

  create: async (values: NewMaterialCategoryRow): Promise<MaterialCategoryRow> => {
    const [row] = await db.orm.insert(materialCategories).values(values).returning();
    return row!;
  },

  /** Updates the org's OWN row; undefined when none matches, so the caller 404s without a read. */
  update: async (
    orgId: string,
    id: string,
    values: MaterialCategoryEdit,
  ): Promise<MaterialCategoryRow | undefined> => {
    const [row] = await db.orm
      .update(materialCategories)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(materialCategories.id, id), eq(materialCategories.orgId, orgId)))
      .returning();
    return row;
  },

  /** Inserts every shared default not yet present. Idempotent: existing codes are left as they are. */
  insertSharedDefaults: async (
    defaults: ReadonlyArray<SharedMaterialCategory>,
  ): Promise<string[]> => {
    if (defaults.length === 0) return [];
    const existing = await db.orm
      .select({ code: sql<string>`lower(${materialCategories.code})` })
      .from(materialCategories)
      .where(isNull(materialCategories.orgId));
    const have = new Set(existing.map((row) => row.code));
    const missing = defaults.filter((d) => !have.has(d.code.toLowerCase()));
    if (missing.length === 0) return [];
    await db.orm
      .insert(materialCategories)
      .values(missing.map((d) => ({ code: d.code, name: d.name, itemType: d.itemType })));
    return missing.map((d) => d.code);
  },

  /**
   * Org rows whose code repeats a shared default: the per-org copies made before the defaults were
   * shared. Listed so the seed can show them before removing them.
   */
  listOrgCopiesOfShared: async (
    sharedCodes: string[],
  ): Promise<Array<Pick<MaterialCategoryRow, 'id' | 'orgId' | 'code' | 'name'>>> => {
    if (sharedCodes.length === 0) return [];
    return db.orm
      .select({
        id: materialCategories.id,
        orgId: materialCategories.orgId,
        code: materialCategories.code,
        name: materialCategories.name,
      })
      .from(materialCategories)
      .where(
        and(
          isNotNull(materialCategories.orgId),
          inArray(
            sql`lower(${materialCategories.code})`,
            sharedCodes.map((code) => code.toLowerCase()),
          ),
        ),
      );
  },

  deleteByIds: async (ids: string[]): Promise<number> => {
    if (ids.length === 0) return 0;
    const deleted = await db.orm
      .delete(materialCategories)
      .where(inArray(materialCategories.id, ids))
      .returning({ id: materialCategories.id });
    return deleted.length;
  },
});

export type MaterialCategoriesRepository = ReturnType<
  typeof createMaterialCategoriesRepository
>;
