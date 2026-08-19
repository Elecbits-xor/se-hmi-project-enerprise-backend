import { foreignKey, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { documents } from './documents.js';
import { memberships, organizations } from './identity.js';
import { projects } from './projects.js';

/** Gerber archive metadata; files are stored in S3 and linked to projects later. */
export const gerberFiles = pgTable(
  'gerber_files',
  {
    // PK = FK: supplied by the caller from the `documents` row this details, so a file
    // has one identity whichever table you reach it through. The FK itself is declared
    // composite in the table config below.
    id: uuid('id').primaryKey(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // Null until the uploaded file is linked to a project.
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
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The link to the supertype. Composite on purpose: matching (id, org_id) against
    // `uq_documents_id_org` is what makes this table's org_id unfalsifiable rather than
    // merely conventional — a Gerber archive row cannot claim an owner its document
    // doesn't have. Cascades, so deleting the document takes this detail with it.
    foreignKey({
      columns: [t.id, t.orgId],
      foreignColumns: [documents.id, documents.orgId],
      name: 'gerber_files_document_fk',
    }).onDelete('cascade'),
    index('idx_gerber_files_org').on(t.orgId),
    index('idx_gerber_files_project').on(t.projectId),
  ],
);
