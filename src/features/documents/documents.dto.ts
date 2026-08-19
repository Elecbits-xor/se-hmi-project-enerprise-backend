import type { DocumentRow } from './documents.repository.js';
import type { Document, DocumentDetail } from './documents.schema.js';

/**
 * Pure row -> response mappers for the documents feature. Each return type is the
 * `z.infer<>` DTO, so a schema change fails to compile here until the mapper is updated —
 * the response can't silently drift from what's documented.
 */
export const toDocument = (r: DocumentRow): Document => ({
  id: r.id,
  projectId: r.projectId,
  kind: r.kind,
  filename: r.filename,
  filetype: r.filetype,
  filekey: r.filekey,
  filesize: r.filesize,
  uploadedByMembershipId: r.uploadedByMembershipId,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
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
