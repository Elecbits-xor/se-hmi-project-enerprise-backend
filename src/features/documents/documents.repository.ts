import { and, asc, desc, eq, ilike, inArray, lte, ne, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import type { PortalType } from '../../shared/constants/constants.js';
import {
  assemblyProjects,
  boxbuildProjects,
  sourcingProjects,
  fabProjects,
  documentShares,
  documents,
  memberships,
  organizations,
  projects,
  rfqRecipients,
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
 * A document row enriched for the response: the uploader's name, so the DTO can nest
 * `{ id, name }` without a second query. Null when the membership is gone.
 *
 * No project here. A library row has no project of its own — the file may sit on several,
 * or none — so anything project-shaped comes back through `SharedDocumentRow` instead.
 */
export type DocumentRow = DocumentInsertRow & {
  ownerOrgName: string;
  uploaderName: string | null;
};

// The library projection: every documents column plus the owning org and the uploader.
const documentSelection = {
  id: documents.id,
  orgId: documents.orgId,
  portalType: documents.portalType,
  uploadedByMembershipId: documents.uploadedByMembershipId,
  filename: documents.filename,
  filetype: documents.filetype,
  filelocation: documents.filelocation,
  filekey: documents.filekey,
  filesize: documents.filesize,
  kindSnapshot: documents.kindSnapshot,
  contentHash: documents.contentHash,
  createdAt: documents.createdAt,
  updatedAt: documents.updatedAt,
  ownerOrgName: organizations.name,
  uploaderName: users.fullName,
};

/**
 * A share row joined to the document it grants — what every project-scoped read returns.
 *
 * `projectId` comes from the SHARE, not the document: a document has no project of its own
 * any more, and the same file may sit on more than one project through more than one row.
 *
 * There is no "is this ours" flag. A list is never mixed (docs/26 D8), so the caller already
 * knows; the row only has to say who OWNS the file, which is the same answer as who shared
 * it and needs no knowledge of who is asking.
 */
export type SharedDocumentRow = DocumentInsertRow & {
  projectId: string;
  projectName: string | null;
  ownerOrgName: string;
  uploaderName: string | null;
  shareId: string;
  note: string | null;
  sharedAt: Date;
  // The face the share addresses — which side of the audience org the file reached. The admin
  // list reads it to say whether a received file is on the org's buying or selling side.
  audiencePortal: PortalType;
};

/** One share as the owner sees it when asking "who currently has this file". */
export type ShareRow = {
  id: string;
  projectId: string;
  projectName: string | null;
  sharedWithOrgId: string;
  sharedWithOrgName: string | null;
  sharedWithPortal: PortalType;
  note: string | null;
  createdAt: Date;
};

// A share's project name, coalesced across every detail table because that is where a
// project's name lives — `projects`, the supertype, has none. Exactly one arm can be non-null
// for a given id, and each query that selects it left-joins all four on the share's project.
// Fabrication was missing at first and went unnoticed only because fab projects never had
// documents attached until that claim was fixed (docs/26 §6.7); box build was missing too, so
// its requirement files listed with an empty project name.
const shareProjectName = sql<
  string | null
>`coalesce(${sourcingProjects.name}, ${assemblyProjects.name}, ${fabProjects.name}, ${boxbuildProjects.projectName})`;

// The share-driven projection. Same document columns as `documentSelection`, minus the
// project (which now comes from the share) and plus who put it there.
const sharedDocumentSelection = {
  id: documents.id,
  orgId: documents.orgId,
  portalType: documents.portalType,
  uploadedByMembershipId: documents.uploadedByMembershipId,
  filename: documents.filename,
  filetype: documents.filetype,
  filelocation: documents.filelocation,
  filekey: documents.filekey,
  filesize: documents.filesize,
  kindSnapshot: documents.kindSnapshot,
  contentHash: documents.contentHash,
  createdAt: documents.createdAt,
  updatedAt: documents.updatedAt,
  projectId: documentShares.projectId,
  projectName: shareProjectName,
  // The org that owns the bytes. On a share row that is also the org that shared it:
  // `document_shares_document_fk` pairs the document with its owner, so `shared_by_org_id`
  // cannot be anyone else. One field answers both questions, and it is never null.
  ownerOrgName: organizations.name,
  uploaderName: users.fullName,
  shareId: documentShares.id,
  note: documentShares.note,
  sharedAt: documentShares.createdAt,
  audiencePortal: documentShares.sharedWithPortal,
};

/**
 * How many audience orgs a list row carries. Three fits the chip row a client renders at
 * phone width, and `total` covers whatever is past it — so raising this later is additive,
 * while lowering it is a visible break. Named because the number appears in the query, in the
 * response contract and in the docs, and they must not drift.
 */
export const SHARE_PREVIEW_LIMIT = 3;

/** One audience org on one document, with that document's whole audience count beside it. */
export type SharePreviewRow = {
  documentId: string;
  orgId: string;
  orgName: string;
  total: number;
};

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally, not as wildcards
 *  (`\` is Postgres's default ILIKE escape char). Same helper the org/vendor lists use. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/**
 * One face, or several. The portal routes always name one; the admin console reads an org's
 * two faces as one list, so the lists below accept a set and match any face in it.
 */
type Faces = PortalType | readonly PortalType[];

const faceMatch = (
  column: typeof documents.portalType | typeof documentShares.sharedWithPortal,
  faces: Faces,
) => (typeof faces === 'string' ? eq(column, faces) : inArray(column, [...faces]));

export const createDocumentsRepository = (db: DbClient) => ({
  insert: async (values: typeof documents.$inferInsert): Promise<DocumentInsertRow> => {
    const rows = await db.orm.insert(documents).values(values).returning();
    return rows[0];
  },

  /**
   * Re-point an existing row at freshly written bytes under the SAME `filekey`.
   *
   * For the generated documents — a PO or PI re-rendered after its agreement moved — where the
   * object is overwritten in place rather than written beside the old one. `filekey` is UNIQUE,
   * which is the schema saying one row per object; a second insert for the same key is a
   * constraint violation, and orphaning the old bytes to dodge it would leave a dead PDF in the
   * bucket for every revision anyone ever made.
   *
   * Deliberately narrow: the size, the name and the fingerprint of what it was rendered from,
   * nothing else. The owner, the face and the kind of a document do not change because it was
   * re-rendered, and letting this touch them would make it a general-purpose update on a table
   * that otherwise has none (see documents.routes). The PO and PI pass no fingerprint: theirs
   * lives on the agreement.
   */
  updateGeneratedFile: async (
    documentId: string,
    values: { filename: string; filesize: number; contentHash?: string },
  ): Promise<void> => {
    await db.orm
      .update(documents)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(documents.id, documentId));
  },

  /**
   * A page of the org's OWN documents — its library — plus the total matching the filter, so
   * the caller can build the page envelope without a second round of its own. Ordered
   * newest-first, with id as the unique tiebreaker so offset paging can't skip or duplicate
   * rows when two documents share a created_at.
   *
   * No project filter any more. A project's file room is a read of `document_shares`
   * (`listShares`), because the rows on it may belong to a vendor or to platform and would
   * never match `org_id = me`. What is left here is what it always really was: everything
   * this org uploaded on this face, KYC and certificates included.
   */
  list: async (opts: {
    orgId: string;
    portalType: Faces;
    kind?: string;
    search?: string;
    sort?: 'asc' | 'desc';
    limit: number;
    offset: number;
  }): Promise<{ rows: DocumentRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const scope = and(
      eq(documents.orgId, opts.orgId),
      faceMatch(documents.portalType, opts.portalType),
      // The code frozen in the snapshot — what the file was labelled, whatever the kind is now.
      opts.kind ? sql`${documents.kindSnapshot}->>'code' = ${opts.kind}` : undefined,
      opts.search ? ilike(documents.filename, likePattern(opts.search)) : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select(documentSelection)
        .from(documents)
        .innerJoin(organizations, eq(organizations.id, documents.orgId))
        .leftJoin(memberships, eq(memberships.id, documents.uploadedByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(scope)
        .orderBy(dir(documents.createdAt), dir(documents.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(documents)
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * Who the given owned documents are currently shared with, capped at `SHARE_PREVIEW_LIMIT`
   * per document — the whole page in ONE query, not one per row.
   *
   * Takes the page's ids rather than re-running the list's filters: the caller already has
   * the rows, and keying on ids means this cannot disagree with the page it decorates.
   *
   * `sharedByOrgId` is the owner, which on an owned list is the caller — `document_shares_document_fk`
   * pairs a document with its owning org, so the sharer of a file can only ever be its owner.
   * A document with no grants simply has no rows here; the caller supplies the empty preview.
   *
   * Three things about the shape are worth stating, because none of them is obvious from the
   * builder calls:
   *
   * - Grouping by (document, audience org) collapses an org holding the same file on several
   *   projects into ONE entry — the preview names companies, not grants. `max(createdAt)` is
   *   then that org's most recent grant, which is what orders it.
   * - The window functions are evaluated AFTER the grouping, so `count(*) over (partition by
   *   document_id)` counts distinct ORGS rather than share rows. That is the "+4" the client
   *   renders.
   * - `row_number()` must be filtered one level up: a window cannot appear in `WHERE`. Hence
   *   the subquery, and hence the explicit `orderBy` on it — the outer select has no ordering
   *   of its own, and "newest first" is a promise the response makes.
   *
   * Self-shares are dropped exactly as `listSharesForDocument` drops them: placing a file on
   * your own project grants it to yourself, and showing that would put the viewer's own name
   * in every row. `projectId` scopes the preview in project mode, so a file shared on two
   * projects does not show project B's vendor on project A's screen.
   */
  listSharePreviews: async (opts: {
    sharedByOrgId: string;
    documentIds: string[];
    projectId?: string;
  }): Promise<SharePreviewRow[]> => {
    if (opts.documentIds.length === 0) return [];

    const ranked = db.orm
      .select({
        documentId: documentShares.documentId,
        orgId: documentShares.sharedWithOrgId,
        // Aggregated rather than grouped on: the name is functionally dependent on the org
        // id, and `max()` is the cheapest way to say so without widening the GROUP BY.
        orgName: sql<string>`max(${organizations.name})`.as('orgName'),
        total: sql<number>`count(*) over (partition by ${documentShares.documentId})`.as(
          'total',
        ),
        // `max(id::text)` only has to break ties stably; Postgres has no `max(uuid)`.
        rn: sql<number>`row_number() over (
          partition by ${documentShares.documentId}
          order by max(${documentShares.createdAt}) desc, max(${documentShares.id}::text) desc
        )`.as('rn'),
      })
      .from(documentShares)
      .innerJoin(organizations, eq(organizations.id, documentShares.sharedWithOrgId))
      .where(
        and(
          eq(documentShares.sharedByOrgId, opts.sharedByOrgId),
          ne(documentShares.sharedWithOrgId, opts.sharedByOrgId),
          inArray(documentShares.documentId, opts.documentIds),
          opts.projectId ? eq(documentShares.projectId, opts.projectId) : undefined,
        ),
      )
      .groupBy(documentShares.documentId, documentShares.sharedWithOrgId)
      .as('ranked');

    return db.orm
      .select({
        documentId: ranked.documentId,
        orgId: ranked.orgId,
        orgName: ranked.orgName,
        // `count()` comes back as a bigint, which the driver hands over as a string — the
        // cast is what keeps `total` a number rather than a silent `"7"`.
        total: sql<number>`${ranked.total}::int`,
      })
      .from(ranked)
      .where(lte(ranked.rn, SHARE_PREVIEW_LIMIT))
      .orderBy(ranked.documentId, ranked.rn);
  },

  /** One document the org OWNS, scoped to its face, with the uploader's name for the
   *  response. A document belonging to the org's other face reads as absent, so the caller
   *  404s rather than learning it exists. Ownership only: a document shared IN by another
   *  org is not reachable here, because it is not this org's — the audience path reads
   *  `document_shares` instead. */
  findById: async (
    orgId: string,
    portalType: PortalType,
    id: string,
  ): Promise<DocumentRow | undefined> => {
    const rows = await db.orm
      .select(documentSelection)
      .from(documents)
      .innerJoin(organizations, eq(organizations.id, documents.orgId))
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
   * One document this org has been GRANTED, by any share on any project, with the same
   * enrichment the project list returns.
   *
   * A separate read rather than a looser `findById`, because ownership and audience are
   * different questions and one of them is a security check: `findById` is what
   * `requireDocumentOwner` uses before a share or a revoke, so if it began returning files
   * shared IN, an org could re-share a file it does not own. Keeping them apart keeps that
   * impossible by construction.
   *
   * No project in the signature. The share row IS the grant, so which project it arrived
   * through does not change whether this org may read the bytes. `limit(1)` because the same
   * file may be shared to the same org on several projects and any one of them answers the
   * question.
   */
  findSharedById: async (
    audienceOrgId: string,
    audiencePortal: PortalType,
    documentId: string,
  ): Promise<SharedDocumentRow | undefined> => {
    const rows = await db.orm
      .select(sharedDocumentSelection)
      .from(documentShares)
      .innerJoin(documents, eq(documents.id, documentShares.documentId))
      .leftJoin(sourcingProjects, eq(sourcingProjects.id, documentShares.projectId))
      .leftJoin(assemblyProjects, eq(assemblyProjects.id, documentShares.projectId))
      .leftJoin(fabProjects, eq(fabProjects.id, documentShares.projectId))
      .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, documentShares.projectId))
      .innerJoin(organizations, eq(organizations.id, documents.orgId))
      .leftJoin(memberships, eq(memberships.id, documents.uploadedByMembershipId))
      .leftJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(documentShares.documentId, documentId),
          eq(documentShares.sharedWithOrgId, audienceOrgId),
          eq(documentShares.sharedWithPortal, audiencePortal),
        ),
      )
      .orderBy(desc(documentShares.createdAt))
      .limit(1);
    return rows[0];
  },

  /**
   * Grant one or more audiences sight of a document on a project.
   *
   * Upsert, not insert: re-sharing the same file to the same audience is the user repeating
   * themselves, not an error, and `uq_document_shares_document_project_audience` is what
   * turns that into one row. Only the note moves — the original `created_at` is kept so the
   * project's file list does not reshuffle when someone re-shares.
   *
   * Takes many documents and many audiences and writes the cross product, because both
   * shapes occur: one file shared with several vendors, and — when a project claims the
   * BOM/Gerber/PnP it was created from — several files self-shared to one org.
   *
   * Takes an optional `tx` because those writes belong to a larger transaction: half of the
   * pair is a file nothing can reach, or a grant to a file that does not exist.
   */
  createShares: async (
    input: {
      documentIds: readonly string[];
      sharedByOrgId: string;
      projectId: string;
      sharedByMembershipId?: string | null;
      note?: string | null;
      audiences: readonly { orgId: string; portalType: PortalType }[];
    },
    tx: DbClient = db,
  ): Promise<number> => {
    if (input.documentIds.length === 0 || input.audiences.length === 0) return 0;
    const rows = await tx.orm
      .insert(documentShares)
      .values(
        input.documentIds.flatMap((documentId) =>
          input.audiences.map((audience) => ({
            documentId,
            sharedByOrgId: input.sharedByOrgId,
            projectId: input.projectId,
            sharedWithOrgId: audience.orgId,
            sharedWithPortal: audience.portalType,
            sharedByMembershipId: input.sharedByMembershipId ?? null,
            note: input.note ?? null,
          })),
        ),
      )
      .onConflictDoUpdate({
        target: [
          documentShares.documentId,
          documentShares.projectId,
          documentShares.sharedWithOrgId,
          documentShares.sharedWithPortal,
        ],
        // `coalesce`, not `excluded.note`: a caller re-sharing to an audience that already
        // has the file usually says nothing about the note, and taking that silence as
        // "clear it" would destroy the old one. The schema has no way to send an explicit
        // null either, so an overwrite here could only ever be accidental. A new note still
        // replaces the old.
        set: {
          note: sql`coalesce(excluded.note, ${documentShares.note})`,
          updatedAt: new Date(),
        },
      })
      .returning({ id: documentShares.id });
    return rows.length;
  },

  /** One share by id, scoped to the org that granted it — enough to find the document it
   *  belongs to so the caller's FACE can be checked before anything is deleted. */
  findShareById: async (
    sharedByOrgId: string,
    shareId: string,
  ): Promise<{ documentId: string } | undefined> => {
    const rows = await db.orm
      .select({ documentId: documentShares.documentId })
      .from(documentShares)
      .where(
        and(
          eq(documentShares.id, shareId),
          eq(documentShares.sharedByOrgId, sharedByOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * Revoke one share. Scoped to the org that GRANTED it, so a recipient cannot delete its
   * own access away and no org can revoke another's grant. The document itself is untouched
   * — it stays in its owner's library, which is the whole point of the share row existing
   * separately from the file.
   */
  deleteShare: async (sharedByOrgId: string, shareId: string): Promise<boolean> => {
    const rows = await db.orm
      .delete(documentShares)
      .where(
        and(
          eq(documentShares.id, shareId),
          eq(documentShares.sharedByOrgId, sharedByOrgId),
        ),
      )
      .returning({ id: documentShares.id });
    return rows.length > 0;
  },

  /**
   * Who ELSE currently has this file, for its owner.
   *
   * Scoped by the granting org for the same reason `deleteShare` is: only the sharer may see
   * the audience it built, and a recipient must never be able to enumerate who else holds a
   * file it was given.
   *
   * Self-shares are excluded. One is written whenever a file is placed on a project — it is
   * how the file sits there at all — so without this predicate the answer to "who has this"
   * would open with the caller's own org, once per project, above the orgs they actually
   * care about. `shared_with_org_id <> shared_by_org_id` is the whole of it: a grant to
   * yourself is not an audience.
   *
   * The cost is that this can no longer answer "which projects is this file on", since the
   * self-share was the only row recording that. Nothing asks it — the document list answers
   * the forward direction, "which files are on project P" — and if something ever does, it
   * deserves its own answer rather than being read off a list of people that includes you.
   */
  listSharesForDocument: async (
    sharedByOrgId: string,
    documentId: string,
  ): Promise<ShareRow[]> => {
    return db.orm
      .select({
        id: documentShares.id,
        projectId: documentShares.projectId,
        projectName: shareProjectName,
        sharedWithOrgId: documentShares.sharedWithOrgId,
        sharedWithOrgName: organizations.name,
        sharedWithPortal: documentShares.sharedWithPortal,
        note: documentShares.note,
        createdAt: documentShares.createdAt,
      })
      .from(documentShares)
      .leftJoin(sourcingProjects, eq(sourcingProjects.id, documentShares.projectId))
      .leftJoin(assemblyProjects, eq(assemblyProjects.id, documentShares.projectId))
      .leftJoin(fabProjects, eq(fabProjects.id, documentShares.projectId))
      .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, documentShares.projectId))
      .leftJoin(organizations, eq(organizations.id, documentShares.sharedWithOrgId))
      .where(
        and(
          eq(documentShares.documentId, documentId),
          eq(documentShares.sharedByOrgId, sharedByOrgId),
          ne(documentShares.sharedWithOrgId, sharedByOrgId),
        ),
      )
      .orderBy(desc(documentShares.createdAt), desc(documentShares.id));
  },

  /**
   * The share-driven read behind both project modes of §4.1. One function rather than a
   * project one and a received one: the joins, the filters and the paging are identical and
   * only the predicate differs, so splitting them would be two copies to keep in step.
   *
   *   `projectId` given    — one project's file room.
   *   `projectId` omitted  — everything shared with this org, across every project.
   *
   * `source` narrows by who granted it: `owned` is the viewer's own shares (including the
   * self-share that puts its own upload on the project), `received` is everyone else's.
   * Always bounded by the AUDIENCE columns, never by the document's own org — an inbound
   * file belongs to the org that shared it, so scoping by `documents.org_id` here would
   * return nothing.
   */
  listShares: async (opts: {
    audienceOrgId: string;
    audiencePortal: Faces;
    projectId?: string;
    source?: 'owned' | 'received';
    kind?: string;
    search?: string;
    sort?: 'asc' | 'desc';
    limit: number;
    offset: number;
  }): Promise<{ rows: SharedDocumentRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const scope = and(
      eq(documentShares.sharedWithOrgId, opts.audienceOrgId),
      faceMatch(documentShares.sharedWithPortal, opts.audiencePortal),
      opts.projectId ? eq(documentShares.projectId, opts.projectId) : undefined,
      opts.source === 'owned'
        ? eq(documentShares.sharedByOrgId, opts.audienceOrgId)
        : opts.source === 'received'
          ? ne(documentShares.sharedByOrgId, opts.audienceOrgId)
          : undefined,
      // The code frozen in the snapshot — what the file was labelled, whatever the kind is now.
      opts.kind ? sql`${documents.kindSnapshot}->>'code' = ${opts.kind}` : undefined,
      opts.search ? ilike(documents.filename, likePattern(opts.search)) : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select(sharedDocumentSelection)
        .from(documentShares)
        .innerJoin(documents, eq(documents.id, documentShares.documentId))
        .leftJoin(sourcingProjects, eq(sourcingProjects.id, documentShares.projectId))
        .leftJoin(assemblyProjects, eq(assemblyProjects.id, documentShares.projectId))
        .leftJoin(fabProjects, eq(fabProjects.id, documentShares.projectId))
        .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, documentShares.projectId))
        .innerJoin(organizations, eq(organizations.id, documents.orgId))
        .leftJoin(memberships, eq(memberships.id, documents.uploadedByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(scope)
        .orderBy(dir(documentShares.createdAt), dir(documentShares.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(documentShares)
        .innerJoin(documents, eq(documents.id, documentShares.documentId))
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * The project's owning org, or undefined if there is no such project. Reads the `projects`
   * supertype rather than a detail table so the answer is the same whichever kind it is.
   * Feeds the share gate (`documents.access.ts`), which needs the owner both to authorise a
   * customer and to bound a vendor's audience.
   */
  findProjectOwnerOrgId: async (projectId: string): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ orgId: projects.orgId })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    return rows[0]?.orgId;
  },

  /**
   * Every vendor org currently holding this project's RFQ.
   *
   * Deliberately the same rows that grant a vendor its read of the project and its right to
   * quote, so file access can never outlive RFQ access — there is no second list to revoke.
   * Returned as a set and in one query rather than answered per org: the share gate asks
   * about the caller and about each requested audience, which would otherwise be one round
   * trip per vendor on a project that may have five.
   */
  findRfqRecipientOrgIds: async (projectId: string): Promise<ReadonlySet<string>> => {
    const rows = await db.orm
      .select({ vendorOrgId: rfqRecipients.vendorOrgId })
      .from(rfqRecipients)
      .where(eq(rfqRecipients.projectId, projectId));
    return new Set(rows.map((row) => row.vendorOrgId));
  },
});

export type DocumentsRepository = ReturnType<typeof createDocumentsRepository>;
