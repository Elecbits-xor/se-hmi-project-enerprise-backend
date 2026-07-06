import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { memberships, organizations } from './identity.js';
import { csProjects } from './projects.js';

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
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // The project this BOM belongs to; null until linked (uploaded first, then
    // attached when a project is created against it).
    projectId: uuid('project_id').references(() => csProjects.id, {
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
    updatedBom: jsonb('updated_bom'), // user-edited BOM (null until edited)
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_bom_files_org').on(t.orgId),
    index('idx_bom_files_project').on(t.projectId),
  ],
);
