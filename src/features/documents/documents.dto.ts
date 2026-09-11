import type { DocumentRow, ShareRow, SharedDocumentRow } from './documents.repository.js';
import type { Document, DocumentDetail, DocumentShare } from './documents.schema.js';

/**
 * Pure row -> response mappers for the documents feature. Each return type is the
 * `z.infer<>` DTO, so a schema change fails to compile here until the mapper is updated —
 * the response can't silently drift from what's documented.
 */
export const toDocument = (r: DocumentRow): Document => ({
  id: r.id,
  // Always null: a library row has no project of its own. The link is a `document_shares`
  // row, so a file's project only exists relative to a viewer, and this mapper has no
  // viewer. The project-scoped list uses `toSharedDocument` instead.
  project: null,
  kind: r.kind,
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
 * The same document as seen through a share: identical shape, but the project comes from the
 * share row rather than the file, because that is where it now lives. Kept as a separate
 * mapper rather than a branch inside `toDocument` so each one takes exactly the row type it
 * can map, and adding a share-only field later cannot silently widen the library response.
 *
 * `projectName` is always set when a share exists (every project has a named detail row), so
 * `?? ''` never triggers in practice.
 */
export const toSharedDocument = (r: SharedDocumentRow): Document => ({
  ...toDocument(r),
  project: { id: r.projectId, name: r.projectName ?? '' },
});

/** The same document plus the download link the detail route mints. The URL is passed in
 *  rather than derived here: presigning is I/O, and mappers stay pure. */
export const toDocumentDetail = (
  r: DocumentRow,
  downloadUrl: string,
): DocumentDetail => ({
  ...toDocument(r),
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

/** The shared-in counterpart of `toDocumentDetail`: same download link, but the project and
 *  the sharer come from the share row. */
export const toSharedDocumentDetail = (
  r: SharedDocumentRow,
  downloadUrl: string,
): DocumentDetail => ({
  ...toSharedDocument(r),
  downloadUrl,
});
