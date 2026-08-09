import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { memberships, organizations } from './identity.js';
import { projects } from './projects.js';

/**
 * Pick & Place (centroid) file metadata; files are stored in S3 and linked to
 * projects later.
 *
 * Deliberately the same shape as `gerber_files` for now: the sheet is stored and
 * forwarded, not read. The parse-derived columns the plan calls for
 * (`column_mapping`, `detected_headers`, `component_count`) land with the centroid
 * parser and the `pnp_components` table — adding them then is an additive
 * migration, and inventing them now would mean NOT NULL columns nothing can fill.
 */
export const pnpFiles = pgTable(
  'pnp_files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // Null until the uploaded file is linked to a project. Points at the supertype,
    // so an assembly or box-build project claims it the same way.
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
    index('idx_pnp_files_org').on(t.orgId),
    index('idx_pnp_files_project').on(t.projectId),
  ],
);
