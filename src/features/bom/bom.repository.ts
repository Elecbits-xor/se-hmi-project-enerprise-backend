import { and, eq, inArray } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { bomFiles } from '../../db/schema/index.js';

/** BOM data access — the only place the BOM feature touches the DB. */
export type BomFileRow = typeof bomFiles.$inferSelect;

export const createBomRepository = (db: DbClient) => ({
  insert: async (values: typeof bomFiles.$inferInsert): Promise<BomFileRow> => {
    const rows = await db.orm.insert(bomFiles).values(values).returning();
    return rows[0];
  },

  /** A BOM file scoped to its org (tenant isolation on read). */
  findById: async (orgId: string, id: string): Promise<BomFileRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(bomFiles)
      .where(and(eq(bomFiles.id, id), eq(bomFiles.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /**
   * Replace the user-edited BOM (`updated_bom`), scoped to the org. Returns the
   * updated row, or undefined if no BOM with that id exists in the org.
   */
  updateUpdatedBom: async (
    orgId: string,
    id: string,
    updatedBom: unknown,
    mergedSourceRows: unknown,
  ): Promise<BomFileRow | undefined> => {
    const rows = await db.orm
      .update(bomFiles)
      .set({ updatedBom, mergedSourceRows, updatedAt: new Date() })
      .where(and(eq(bomFiles.id, id), eq(bomFiles.orgId, orgId)))
      .returning();
    return rows[0];
  },

  /** Delete rows for the given S3 keys, scoped to the org. */
  deleteByKeys: async (orgId: string, keys: string[]): Promise<void> => {
    if (keys.length === 0) return;
    await db.orm
      .delete(bomFiles)
      .where(and(eq(bomFiles.orgId, orgId), inArray(bomFiles.filekey, keys)));
  },
});

export type BomRepository = ReturnType<typeof createBomRepository>;
