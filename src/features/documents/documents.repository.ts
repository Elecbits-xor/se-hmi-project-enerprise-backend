import { and, desc, eq, ilike, inArray, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { documents } from '../../db/schema/index.js';

/**
 * Data access for the general document store — the only place the `documents` table is
 * touched. Org-scoped: every query is bounded by the caller's org id (tenant isolation),
 * and the project link is guarded further by the table's composite FK, so a document can
 * never be attached to another org's project even if a service forgot to check.
 */

export type DocumentRow = typeof documents.$inferSelect;

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally, not as wildcards
 *  (`\` is Postgres's default ILIKE escape char). Same helper the org/vendor lists use. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

export const createDocumentsRepository = (db: DbClient) => ({
  insert: async (values: typeof documents.$inferInsert): Promise<DocumentRow> => {
    const rows = await db.orm.insert(documents).values(values).returning();
    return rows[0];
  },

  /**
   * A page of the org's documents plus the total matching the filter, so the caller can
   * build the page envelope without a second round of its own. Ordered newest-first, with
   * id as the unique tiebreaker so offset paging can't skip or duplicate rows when two
   * documents share a created_at.
   */
  list: async (opts: {
    orgId: string;
    projectId?: string;
    kind?: string;
    search?: string;
    limit: number;
    offset: number;
  }): Promise<{ rows: DocumentRow[]; total: number }> => {
    const scope = and(
      eq(documents.orgId, opts.orgId),
      opts.projectId ? eq(documents.projectId, opts.projectId) : undefined,
      opts.kind ? eq(documents.kind, opts.kind) : undefined,
      opts.search ? ilike(documents.filename, likePattern(opts.search)) : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select()
        .from(documents)
        .where(scope)
        .orderBy(desc(documents.createdAt), desc(documents.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(documents)
        .where(scope),
    ]);
    return { rows, total };
  },

  /** One document scoped to its org (tenant isolation on read). */
  findById: async (orgId: string, id: string): Promise<DocumentRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** Delete rows for the given S3 keys, scoped to the org. Mirrors the typed file tables'
   *  `deleteByKeys`, and is what keeps this table in step when a BOM or Gerber is removed
   *  through the generic upload route. */
  deleteByKeys: async (orgId: string, keys: string[]): Promise<void> => {
    if (keys.length === 0) return;
    await db.orm
      .delete(documents)
      .where(and(eq(documents.orgId, orgId), inArray(documents.filekey, keys)));
  },

  /**
   * Point the given documents at a project.
   *
   * Called when a project creation claims BOM / Gerber / PnP files, from inside that same
   * transaction: those uploads land unattached and are claimed later, and each typed table
   * keeps its own `project_id`, so without this the document rows would stay unattached and
   * "every document for project X" would quietly omit them. The ids ARE the typed rows'
   * ids — the typed tables are subtypes of this one — so no lookup is needed.
   */
  attachToProject: async (
    orgId: string,
    projectId: string,
    ids: string[],
  ): Promise<void> => {
    if (ids.length === 0) return;
    await db.orm
      .update(documents)
      .set({ projectId, updatedAt: new Date() })
      .where(and(eq(documents.orgId, orgId), inArray(documents.id, ids)));
  },
});

export type DocumentsRepository = ReturnType<typeof createDocumentsRepository>;
