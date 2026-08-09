import { and, eq, inArray } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { gerberFiles } from '../../db/schema/index.js';

/** Gerber data access — the only place the Gerber feature touches the DB. */
export type GerberFileRow = typeof gerberFiles.$inferSelect;

export const createGerberRepository = (db: DbClient) => ({
  insert: async (values: typeof gerberFiles.$inferInsert): Promise<GerberFileRow> => {
    const rows = await db.orm.insert(gerberFiles).values(values).returning();
    return rows[0];
  },

  /** A Gerber file scoped to its org (tenant isolation on read). */
  findById: async (orgId: string, id: string): Promise<GerberFileRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(gerberFiles)
      .where(and(eq(gerberFiles.id, id), eq(gerberFiles.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** Delete rows for the given S3 keys, scoped to the org. */
  deleteByKeys: async (orgId: string, keys: string[]): Promise<void> => {
    if (keys.length === 0) return;
    await db.orm
      .delete(gerberFiles)
      .where(and(eq(gerberFiles.orgId, orgId), inArray(gerberFiles.filekey, keys)));
  },
});

export type GerberRepository = ReturnType<typeof createGerberRepository>;
