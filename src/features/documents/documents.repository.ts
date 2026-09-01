import { and, desc, eq, ilike, inArray, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import type { PortalType } from '../../shared/constants/constants.js';
import {
  assemblyProjects,
  csProjects,
  documents,
  memberships,
  users,
} from '../../db/schema/index.js';

/**
 * Data access for the general document store — the only place the `documents` table is
 * touched. Every read is bounded by (org_id, portal_type): the org is tenant isolation, the
 * face keeps one company's two sides apart, so a vendor-side member cannot reach the
 * customer side's files or the reverse. The project link is guarded further by the table's
 * composite FK, so a document can never be attached to another org's project even if a
 * service forgot to check.
 *
 * Every function that reads or deletes takes the caller's face; there is deliberately no
 * default, so a new query has to state which side it is acting on.
 */

/** The raw table row — what `insert` returns (used only for its id). */
export type DocumentInsertRow = typeof documents.$inferSelect;

/**
 * A document row enriched for the response: the project's name (resolved from whichever
 * detail table owns it — the `projects` supertype has no name) and the uploader's name, so
 * the DTO can nest `{ id, name }` without a second query. Names are null when the project /
 * membership is absent. This is what the read paths (`list`, `findById`) return.
 */
export type DocumentRow = DocumentInsertRow & {
  projectName: string | null;
  uploaderName: string | null;
};

// Shared projection: every documents column plus the two resolved names. Project name is
// coalesced across the detail tables because that's where the name lives, not on `projects`;
// a new project kind adds a coalesce arm here.
const documentSelection = {
  id: documents.id,
  orgId: documents.orgId,
  portalType: documents.portalType,
  projectId: documents.projectId,
  uploadedByMembershipId: documents.uploadedByMembershipId,
  filename: documents.filename,
  filetype: documents.filetype,
  filelocation: documents.filelocation,
  filekey: documents.filekey,
  filesize: documents.filesize,
  kind: documents.kind,
  createdAt: documents.createdAt,
  updatedAt: documents.updatedAt,
  projectName: sql<string | null>`coalesce(${csProjects.name}, ${assemblyProjects.name})`,
  uploaderName: users.fullName,
};

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally, not as wildcards
 *  (`\` is Postgres's default ILIKE escape char). Same helper the org/vendor lists use. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

export const createDocumentsRepository = (db: DbClient) => ({
  insert: async (values: typeof documents.$inferInsert): Promise<DocumentInsertRow> => {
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
    portalType: PortalType;
    projectId?: string;
    kind?: string;
    search?: string;
    limit: number;
    offset: number;
  }): Promise<{ rows: DocumentRow[]; total: number }> => {
    const scope = and(
      eq(documents.orgId, opts.orgId),
      eq(documents.portalType, opts.portalType),
      opts.projectId ? eq(documents.projectId, opts.projectId) : undefined,
      opts.kind ? eq(documents.kind, opts.kind) : undefined,
      opts.search ? ilike(documents.filename, likePattern(opts.search)) : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select(documentSelection)
        .from(documents)
        .leftJoin(csProjects, eq(csProjects.id, documents.projectId))
        .leftJoin(assemblyProjects, eq(assemblyProjects.id, documents.projectId))
        .leftJoin(memberships, eq(memberships.id, documents.uploadedByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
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

  /** One document scoped to its org AND face, enriched with project + uploader names for
   *  the response. A document belonging to the org's other face reads as absent, so the
   *  caller 404s rather than learning it exists. */
  findById: async (
    orgId: string,
    portalType: PortalType,
    id: string,
  ): Promise<DocumentRow | undefined> => {
    const rows = await db.orm
      .select(documentSelection)
      .from(documents)
      .leftJoin(csProjects, eq(csProjects.id, documents.projectId))
      .leftJoin(assemblyProjects, eq(assemblyProjects.id, documents.projectId))
      .leftJoin(memberships, eq(memberships.id, documents.uploadedByMembershipId))
      .leftJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(documents.id, id),
          eq(documents.orgId, orgId),
          eq(documents.portalType, portalType),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * One document by its S3 KEY, scoped to org AND face — the read counterpart of
   * `deleteByKeys` below, and the same predicate for the same reason.
   *
   * Exists because a caller that just uploaded a file holds its key, not its id (the upload
   * response returns `{ filename, key, location }`), and something has to turn that key back
   * into a row before it can be referenced elsewhere. Scoping by (org, face) is what makes it
   * a proof of ownership rather than a lookup: a key naming another org's file — or the other
   * face of the caller's own org — reads as absent, so the caller learns nothing about it.
   *
   * Unenriched on purpose: this answers "is this mine, and what is it?", not "show it to a
   * user". The read paths above stay the way to fetch a document for display.
   */
  findByKey: async (
    orgId: string,
    portalType: PortalType,
    filekey: string,
  ): Promise<DocumentInsertRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.filekey, filekey),
          eq(documents.orgId, orgId),
          eq(documents.portalType, portalType),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * Delete rows for the given S3 keys, scoped to the org. Mirrors the typed file tables'
   * `deleteByKeys`, and is what keeps this table in step when a BOM or Gerber is removed
   * through the generic upload route.
   *
   * `portalType` is what stops one side of a two-faced org deleting the other's files by
   * passing their keys, so the org-scoped routes ALWAYS pass it. It is optional only for
   * god-mode, which is allowed on both faces: `filekey` is unique, so (org, keys) already
   * names the exact rows, and demanding a face there would add no precision — only a way to
   * get it wrong.
   *
   * Returns the keys it actually removed, which is the point: the caller uses THAT list to
   * clean up the typed tables and S3, never the keys it was handed. A key the predicate
   * rejected therefore reaches nothing downstream — otherwise a vendor could name a
   * customer's key and, while this row stayed safe, still destroy the object behind it.
   */
  deleteByKeys: async (
    orgId: string,
    keys: string[],
    portalType?: PortalType,
  ): Promise<string[]> => {
    if (keys.length === 0) return [];
    const removed = await db.orm
      .delete(documents)
      .where(
        and(
          eq(documents.orgId, orgId),
          portalType ? eq(documents.portalType, portalType) : undefined,
          inArray(documents.filekey, keys),
        ),
      )
      .returning({ filekey: documents.filekey });
    return removed.map((r) => r.filekey);
  },

  /**
   * Point the given documents at a project.
   *
   * Called when a project creation claims BOM / Gerber / PnP files, from inside that same
   * transaction: those uploads land unattached and are claimed later, and each typed table
   * keeps its own `project_id`, so without this the document rows would stay unattached and
   * "every document for project X" would quietly omit them. The ids ARE the typed rows'
   * ids — the typed tables are subtypes of this one — so no lookup is needed.
   *
   * No face predicate here, unlike the reads: the ids come from typed files just claimed by
   * a project, and those tables are mounted on the customer tree only, so the rows are
   * customer-side by construction. Requiring one would push knowledge of portals into the
   * project repositories for nothing.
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
