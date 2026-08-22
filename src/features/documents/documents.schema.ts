import { z } from '../../shared/zod.js';
import { MAX_KIND_LENGTH } from '../uploads/upload.controller.js';

/**
 * Request + response schemas for the documents routes (Zod) — the general `documents`
 * store: the KYC papers gathered at onboarding, the invoices and inward invoices a project
 * accumulates stage by stage, and every other file with no parsed shape of its own.
 *
 * Both request and response are Zod so the docs and the TS types can't drift. Uploading is
 * not here: it goes through the shared pipeline (POST /uploads/document), which is also what
 * mirrors BOM / Gerber / PnP files into this table.
 */

// The paging envelope every list in this codebase returns.
const paginationShape = {
  total: z.number().int(), // total matching the filter, across all pages
  limit: z.number().int(),
  offset: z.number().int(),
};

/**
 * Query for the document list. `projectId` narrows to one project's paperwork, `kind` to one
 * label, `search` is a case-insensitive substring over the original filename. `limit`/
 * `offset` arrive as strings, so they're coerced and bounded — a caller can't ask for
 * everything at once.
 */
export const listDocumentsQuerySchema = z.object({
  projectId: z.string().uuid().optional(),
  kind: z.string().trim().min(1).max(MAX_KIND_LENGTH).optional(),
  search: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListDocumentsQuery = z.infer<typeof listDocumentsQuerySchema>;

// The stored facts about one document. `filekey` is exposed because the batch delete on the
// generic upload route is keyed by it; the bytes themselves are only ever reachable through
// a presigned URL, never this key. `project` and `uploadedByMembership` are resolved to
// `{ id, name }` so the client can render a label without a second lookup — both nullable
// (a document may be org-level with no project, and its uploader's membership may be gone).
const documentShape = {
  id: z.string().uuid(),
  project: z.object({ id: z.string().uuid(), name: z.string() }).nullable(),
  kind: z.string().nullable(),
  filename: z.string(),
  filetype: z.string(),
  filekey: z.string(),
  filesize: z.number().int(),
  uploadedByMembership: z
    .object({ id: z.string().uuid(), name: z.string().nullable() })
    .nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
};

export const documentSchema = z.object(documentShape).openapi('Document');

export type Document = z.infer<typeof documentSchema>;

/** One document plus a short-lived download link, minted per request by the detail route. */
export const documentDetailSchema = z
  .object({ ...documentShape, downloadUrl: z.string().url() })
  .openapi('DocumentDetail');

export type DocumentDetail = z.infer<typeof documentDetailSchema>;

/** A page of documents plus the paging envelope. */
export const documentListSchema = z
  .object({
    documents: z.array(documentSchema),
    pagination: z.object(paginationShape),
  })
  .openapi('DocumentList');

export type DocumentList = z.infer<typeof documentListSchema>;
