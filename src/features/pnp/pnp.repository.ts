import { and, eq, inArray } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { pnpFiles } from '../../db/schema/index.js';

/** Pick & Place data access — the only place the PNP feature touches the DB. */
export type PnpFileRow = typeof pnpFiles.$inferSelect;

export const createPnpRepository = (db: DbClient) => ({
  insert: async (values: typeof pnpFiles.$inferInsert): Promise<PnpFileRow> => {
    const rows = await db.orm.insert(pnpFiles).values(values).returning();
    return rows[0];
  },

  /** A PNP file scoped to its org (tenant isolation on read). */
  findById: async (orgId: string, id: string): Promise<PnpFileRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(pnpFiles)
      .where(and(eq(pnpFiles.id, id), eq(pnpFiles.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /**
   * Replace the user-edited placements (`updated_pnp`), scoped to the org. Returns the
   * updated row, or undefined if no PNP file with that id exists in the org.
   */
  updateUpdatedPnp: async (
    orgId: string,
    id: string,
    updatedPnp: unknown,
  ): Promise<PnpFileRow | undefined> => {
    const rows = await db.orm
      .update(pnpFiles)
      .set({ updatedPnp, updatedAt: new Date() })
      .where(and(eq(pnpFiles.id, id), eq(pnpFiles.orgId, orgId)))
      .returning();
    return rows[0];
  },

  /** Delete rows for the given S3 keys, scoped to the org. */
  deleteByKeys: async (orgId: string, keys: string[]): Promise<void> => {
    if (keys.length === 0) return;
    await db.orm
      .delete(pnpFiles)
      .where(and(eq(pnpFiles.orgId, orgId), inArray(pnpFiles.filekey, keys)));
  },
});

export type PnpRepository = ReturnType<typeof createPnpRepository>;
