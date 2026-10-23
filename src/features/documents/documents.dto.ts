import type { DocumentRow, ShareRow, SharedDocumentRow } from './documents.repository.js';
import type {
  Document,
  DocumentDetail,
  DocumentShare,
  DocumentSharedWith,
} from './documents.schema.js';

/**
 * Pure row -> response mappers for the documents feature. Each return type is the
 * `z.infer<>` DTO, so a schema change fails to compile here until the mapper is updated —
 * the response can't silently drift from what's documented.
 */
const toDocumentBase = (r: DocumentRow): Omit<Document, 'sharedWith'> => ({
  id: r.id,
  // Always null: a library row has no project of its own. The link is a `document_shares`
  // row, so a file's project only exists relative to a viewer, and this mapper has no
  // viewer. The project-scoped list uses `toSharedDocument` instead.
  project: null,
  kindSnapshot: r.kindSnapshot,
  filename: r.filename,
  filetype: r.filetype,
  filekey: r.filekey,
  filesize: r.filesize,
  uploadedByMembership: r.uploadedByMembershipId
    ? { id: r.uploadedByMembershipId, name: r.uploaderName }
    : null,
  // The owner, straight off the document. On a shared row that is also the sender, so this
  // one line serves both tabs — `document_shares_document_fk` pairs a document with its
  // owning org, which is what makes "shared by" and "owned by" the same answer.
  ownerOrg: { id: r.orgId, name: r.ownerOrgName },
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

/**
 * A list row: the base plus its audience preview.
 *
 * `sharedWith` is passed in rather than derived — building it is a query, and mappers stay
 * pure. The caller decides: an owned row gets its audience (possibly an empty one), a row
 * shared IN gets null, because someone else's audience is not ours to enumerate.
 *
 * The download route uses `toDocumentBase` instead, so it cannot pick the field up by
 * accident: there is no detail screen behind it, and a preview nothing renders is a query
 * per download.
 */
export const toDocument = (
  r: DocumentRow,
  sharedWith: DocumentSharedWith | null,
): Document => ({ ...toDocumentBase(r), sharedWith });

/**
 * The same document as seen through a share: identical shape, but the project comes from the
 * share row rather than the file, because that is where it now lives. Kept as a separate
 * mapper rather than a branch inside `toDocument` so each one takes exactly the row type it
 * can map, and adding a share-only field later cannot silently widen the library response.
 *
 * `projectName` is always set when a share exists (every project has a named detail row), so
 * `?? ''` never triggers in practice.
 *
 * `sharedWith` is still the caller's to decide, because this mapper serves both project-room
 * lists: your OWN files on a project carry their audience, files shared IN carry null.
 */
export const toSharedDocument = (
  r: SharedDocumentRow,
  sharedWith: DocumentSharedWith | null,
): Document => ({
  ...toDocument(r, sharedWith),
  project: { id: r.projectId, name: r.projectName ?? '' },
});

/** The same document plus the download link the route mints. The URL is passed in rather than
 *  derived here: presigning is I/O, and mappers stay pure. Built from the BASE, so the audience
 *  preview is absent rather than null — see `documentDetailSchema`. */
export const toDocumentDetail = (
  r: DocumentRow,
  downloadUrl: string,
): DocumentDetail => ({
  ...toDocumentBase(r),
  downloadUrl,
});

/** One grant as its author sees it. `projectName` and the org name are resolved by the
 *  query, so this stays a rename. */
export const toShare = (r: ShareRow): DocumentShare => ({
  id: r.id,
  project: { id: r.projectId, name: r.projectName ?? '' },
  sharedWithOrg: { id: r.sharedWithOrgId, name: r.sharedWithOrgName ?? '' },
  sharedWithPortal: r.sharedWithPortal,
  note: r.note,
  createdAt: r.createdAt.toISOString(),
});

/** The shared-in counterpart of `toDocumentDetail`: same download link, but the project comes
 *  from the share row. Also base-shaped, so neither download path carries an audience. */
export const toSharedDocumentDetail = (
  r: SharedDocumentRow,
  downloadUrl: string,
): DocumentDetail => ({
  ...toDocumentBase(r),
  project: { id: r.projectId, name: r.projectName ?? '' },
  downloadUrl,
});
