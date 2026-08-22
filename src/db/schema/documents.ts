import { sql } from 'drizzle-orm';
import {
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { portalType } from './enums.js';
import { memberships, organizations } from './identity.js';
import { projects } from './projects.js';

/**
 * documents — the general file store.
 *
 * One table for every kind of uploaded file that has no parsed shape of its own: the
 * KYC papers collected while onboarding a company, the invoices and inward invoices a
 * project accumulates stage by stage, and whatever the next stage turns out to need. A
 * new kind of document is therefore never a new table. The typed engineering artifacts
 * keep their own tables (`bom_files`, `pnp_files`, `gerber_files`) because each grows
 * columns — extracted rows, layer data — that mean nothing to the others.
 *
 * It is also the SUPERTYPE of those tables: `bom_files.id` is a documents id, not a fresh
 * uuid, exactly as `cs_projects.id` is a `projects` id. So one file has one identity
 * whichever table you reach it through, and a typed row cannot exist without the document
 * it details.
 *
 * As with those tables only the metadata lives here; the bytes are in S3 and `filekey`
 * is the object key. Documents are org-private AND face-private: every read is scoped by
 * (`org_id`, `portal_type`), so neither a counterparty org nor the org's OTHER face can
 * reach a file. That second half matters because one company can hold both faces — its
 * vendor-side KYC papers must not be visible to its customer-side staff, or the reverse.
 */
export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Carries its own FK rather than relying on the composite one below: `project_id`
    // is nullable, and Postgres skips a composite FK entirely once any of its columns
    // is NULL — so an unattached document would have nothing tying it to a real org.
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // The project this document belongs to. Most have one; null covers the org-level
    // papers (KYC) and anything uploaded before the project it will hang off exists.
    // Points at the supertype, so every project kind attaches documents the same way.
    projectId: uuid('project_id'),
    uploadedByMembershipId: uuid('uploaded_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    // Which face of the org owns this file. Set from the portal the upload arrived
    // through, never from the client, and part of every read's predicate. A file has a
    // face of its own rather than borrowing the uploader's: `uploaded_by_membership_id`
    // is ON DELETE SET NULL, so deriving it from the member would lose the face — and
    // silently widen who can see the document — the moment that person left.
    portalType: portalType('portal_type').notNull(),
    filename: text('filename').notNull(), // original file name
    filetype: text('filetype').notNull(), // MIME content type
    filelocation: text('filelocation').notNull(), // S3 URL
    filekey: text('filekey').notNull().unique(), // S3 object key
    filesize: integer('filesize').notNull(), // bytes
    // What the document IS to a human ('inward_invoice', 'gst_certificate', …), as
    // opposed to `filetype`, which is only its MIME type. Text and nullable rather
    // than a pgEnum — the set is still being discovered, so Zod validates it at the
    // boundary and a new kind costs no migration. The role `submissions.kind` plays.
    kind: text('kind'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Composite against `uq_projects_id_org`, the same trick `cs_projects` uses:
    // matching the project together with the org that owns it is what makes attaching
    // a document to ANOTHER org's project impossible in the database, rather than
    // merely checked in a service. Cascades, so deleting a project takes its document
    // rows with it — the S3 objects are swept separately.
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'documents_project_fk',
    }).onDelete('cascade'),
    // Redundant as a key — `id` is already unique on its own — and that is exactly the
    // point: each typed file table keeps its own copy of org_id and points a COMPOSITE FK
    // at this pair, so Postgres rejects any typed row claiming an owner its document
    // doesn't have. Without this there is nothing for such an FK to reference. Mirrors
    // `uq_projects_id_org`.
    unique('uq_documents_id_org').on(t.id, t.orgId),
    // (org_id, portal_type) is every read's predicate now, not org_id alone.
    index('idx_documents_org_portal').on(t.orgId, t.portalType),
    index('idx_documents_project').on(t.projectId),
    // Trigram GIN index for the document-list substring search (filename ILIKE '%q%').
    // A leading wildcard can't use a btree, so trigram is what makes that search
    // index-backed. One column, unlike the org and project lists, because a file is
    // searched by the name its uploader saw and nothing else. Requires the pg_trgm
    // extension (enabled in 0023).
    index('idx_documents_filename_trgm').using('gin', sql`${t.filename} gin_trgm_ops`),
  ],
);
