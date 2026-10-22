/**
 * Public surface of the documents module — the general `documents` store: every uploaded
 * file that has no parsed shape of its own (KYC papers, a project's invoices and inward
 * invoices), plus a mirrored row for each BOM / Gerber / Pick & Place upload, so one query
 * answers "all the paperwork for this project".
 *
 * Read-only: files arrive AND leave through the shared pipeline (features/uploads), which
 * writes this table for every type. A route file per tree (documents.routes.ts /
 * documents.vendor.routes.ts) driving one controller — the tree decides which face of the
 * org is read. Other code imports from here, not from the individual files.
 */
export { documentsRoutes } from './documents.routes.js';
export { vendorDocumentsRoutes } from './documents.vendor.routes.js';
export { adminDocumentsRoutes } from './documents.admin.routes.js';
export { registerAdminDocumentsDocs } from './documents.admin.docs.js';
export { registerDocumentsDocs } from './documents.docs.js';
export type {
  Document,
  DocumentDetail,
  DocumentList,
  ListDocumentsQuery,
} from './documents.schema.js';
