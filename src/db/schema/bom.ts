import {
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { documents } from './documents.js';
import { memberships, organizations } from './identity.js';
import { projects } from './projects.js';

/**
 * bom_files — a BOM file uploaded for an org and stored in S3.
 *
 * We keep only the metadata here; the bytes live in S3 (`filekey` is the object
 * key, `filelocation` its URL). Parsed BOM data is returned to the caller but not
 * persisted yet (added when the AI parser lands).
 */
export const bomFiles = pgTable(
  'bom_files',
  {
    // PK = FK: supplied by the caller from the `documents` row this details, so a file
    // has one identity whichever table you reach it through. The FK itself is declared
    // composite in the table config below.
    id: uuid('id').primaryKey(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // The project this BOM belongs to; null until linked (uploaded first, then
    // attached when a project is created against it). Points at the supertype, so
    // the one column serves every project kind that consumes a BOM — component
    // sourcing today, assembly and box build as they land.
    projectId: uuid('project_id').references(() => projects.id, {
      onDelete: 'set null',
    }),
    uploadedByMembershipId: uuid('uploaded_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    filename: text('filename').notNull(), // original file name
    filetype: text('filetype').notNull(), // MIME content type
    filelocation: text('filelocation').notNull(), // S3 URL
    filekey: text('filekey').notNull().unique(), // S3 object key
    extractedBom: jsonb('extracted_bom'), // AI's original parse (set once, immutable)
    updatedBom: jsonb('updated_bom'), // user-edited BOM, deduped (null until edited)
    // Original rows collapsed by the MPN-merge on save — only the MPNs that had
    // duplicates — so the UI can show which lines were merged. Null until edited.
    mergedSourceRows: jsonb('merged_source_rows'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The link to the supertype. Composite on purpose: matching (id, org_id) against
    // `uq_documents_id_org` is what makes this table's org_id unfalsifiable rather than
    // merely conventional — a BOM row cannot claim an owner its document
    // doesn't have. Cascades, so deleting the document takes this detail with it.
    foreignKey({
      columns: [t.id, t.orgId],
      foreignColumns: [documents.id, documents.orgId],
      name: 'bom_files_document_fk',
    }).onDelete('cascade'),
    index('idx_bom_files_org').on(t.orgId),
    index('idx_bom_files_project').on(t.projectId),
  ],
);
