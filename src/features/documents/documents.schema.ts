import { z } from '../../shared/zod.js';
import {
  DOCUMENT_KIND_CODE_MAX_LENGTH,
  PORTAL_TYPES,
} from '../../shared/constants/constants.js';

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
 * Query for the document list. `kind` narrows to one document kind's code, `search` is a case-insensitive
 * substring over the original filename. `limit`/`offset` arrive as strings, so they're
 * coerced and bounded — a caller can't ask for everything at once.
 *
 * `projectId` does not narrow the same list; it picks a different one. Without it the answer
 * is the org's own library (its uploads on this face, KYC included); with it, the project's
 * file room, read from `document_shares` — which cannot be a filter on the library, because
 * the rows a vendor or platform put there belong to THEIR org (docs/26 §4.1).
 *
 * `source` says whose shares to count, and **omitting it means `owned`** — never a mix. The
 * client is two tabs, "my drive" and "shared with me", each with its own project filter, so a
 * list holding both would belong to neither; there is no `all` for the same reason (docs/26
 * D8). `received` is also the only thing that reaches inbound files at all: they belong to the
 * sharing org, so the library query never sees them.
 */
export const listDocumentsQuerySchema = z.object({
  projectId: z.string().uuid().optional(),
  source: z.enum(['owned', 'received']).optional(),
  kind: z
    .string()
    .trim()
    .toLowerCase()
    .min(1)
    .max(DOCUMENT_KIND_CODE_MAX_LENGTH)
    .optional(),
  search: z.string().trim().optional(),
  // Upload date (the share date in a project's file room), newest first unless `asc`.
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListDocumentsQuery = z.infer<typeof listDocumentsQuerySchema>;

/**
 * Query for one document's download link. `disposition=attachment` signs the link so the browser
 * SAVES the file under its original name; without it the link serves the object as stored, which
 * for a PDF or an image is inline — what the in-app viewers (iframe, img) need, and a page change
 * for a download button.
 */
export const getDocumentQuerySchema = z.object({
  disposition: z.enum(['attachment']).optional(),
});

export type GetDocumentQuery = z.infer<typeof getDocumentQuerySchema>;

/**
 * Who this org has put the file in front of, as a row-sized preview: the most recently
 * granted audience orgs, capped, plus `total` so a client can render "+4 more" without
 * having to wonder whether the list was cut short. One org appears once however many
 * projects it holds the file on — the chip row names companies, not grants.
 *
 * The authoritative list stays `GET /documents/{id}/shares`: it carries the project, the
 * note and the share id a revoke needs, none of which belong in a label.
 */
const sharedWithSchema = z.object({
  orgs: z.array(z.object({ id: z.string().uuid(), name: z.string() })),
  total: z.number().int(),
});

export type DocumentSharedWith = z.infer<typeof sharedWithSchema>;

// The stored facts about one document. `filekey` is exposed because the batch delete on the
// generic upload route is keyed by it; the bytes themselves are only ever reachable through
// a presigned URL, never this key. `project` and `uploadedByMembership` are resolved to
// `{ id, name }` so the client can render a label without a second lookup — both nullable
// (a document may be org-level with no project, and its uploader's membership may be gone).
const documentBaseShape = {
  id: z.string().uuid(),
  project: z.object({ id: z.string().uuid(), name: z.string() }).nullable(),
  // The document kind as it read when the file was labelled, frozen: what to show, even once the
  // kind is withdrawn. `code` is what `?kind=` matches. Null on files no person files under — box
  // build and chat attachments, inward photos, production media.
  kindSnapshot: z
    .object({ id: z.string().uuid(), code: z.string(), name: z.string() })
    .nullable(),
  filename: z.string(),
  filetype: z.string(),
  filekey: z.string(),
  filesize: z.number().int(),
  uploadedByMembership: z
    .object({ id: z.string().uuid(), name: z.string().nullable() })
    .nullable(),
  // The org that owns this file — you on your own tabs, the sender on "shared with me".
  // Never null: `org_id` is a NOT NULL foreign key, and on a shared row the sharer IS the
  // owner, since `document_shares_document_fk` pairs a document with its owning org.
  //
  // There is deliberately no `source` field beside it. A list is never mixed (D8), so the
  // tab that made the request already knows which kind it asked for, and a per-row copy
  // would only restate the query back to the caller.
  ownerOrg: z.object({ id: z.string().uuid(), name: z.string() }),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
};

/**
 * A LIST row: the base plus its audience preview.
 *
 * `sharedWith` is present only on a file this org OWNS, and **null on a file shared IN** —
 * who else holds someone else's document is not this org's to enumerate, which is the same
 * answer `GET /documents/{id}/shares` gives by 404ing for a non-owner. Null rather than `[]`
 * because an empty array is a claim ("nobody has it") and this is a refusal to answer.
 */
const documentShape = {
  ...documentBaseShape,
  sharedWith: sharedWithSchema.nullable(),
};

export const documentSchema = z.object(documentShape).openapi('Document');

export type Document = z.infer<typeof documentSchema>;

/**
 * One document plus a short-lived download link.
 *
 * Deliberately the BASE shape, without `sharedWith`: this route exists to mint a download URL
 * — there is no detail screen behind it — so computing an audience preview here would be a
 * query per download for a field nothing renders. Its absence is also honest, where a `null`
 * would have to mean "we did not look" on the very rows where it means "not yours" in a list.
 */
export const documentDetailSchema = z
  .object({ ...documentBaseShape, downloadUrl: z.string().url() })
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

/**
 * Body for placing an already-uploaded file on a project (endpoint 8).
 *
 * Audiences are named by ORG only — the face is derived, never supplied, because on a given
 * project an org is either the customer who owns it or a vendor holding its RFQ and cannot
 * be both (docs/26 D5). Bounded on both ends: at least one audience, or the request means
 * nothing, and at most fifty, which is far past any real RFQ.
 */
export const createDocumentSharesSchema = z.object({
  projectId: z.string().uuid(),
  audienceOrgIds: z.array(z.string().uuid()).min(1).max(50),
  note: z.string().trim().max(500).optional(),
});

export type CreateDocumentSharesInput = z.infer<typeof createDocumentSharesSchema>;

/** One grant, as the file's owner sees it when asking who currently has it. */
export const documentShareSchema = z
  .object({
    id: z.string().uuid(),
    project: z.object({ id: z.string().uuid(), name: z.string() }),
    sharedWithOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    sharedWithPortal: z.enum(PORTAL_TYPES),
    note: z.string().nullable(),
    createdAt: z.string().datetime(),
  })
  .openapi('DocumentShare');

export type DocumentShare = z.infer<typeof documentShareSchema>;

/** The envelope both the create and the list return, so a client can render the new state
 *  without a second call. No paging: a file's audience is a handful of orgs, not a page. */
export const documentShareListSchema = z
  .object({ shares: z.array(documentShareSchema) })
  .openapi('DocumentShareList');

export type DocumentShareList = z.infer<typeof documentShareListSchema>;
