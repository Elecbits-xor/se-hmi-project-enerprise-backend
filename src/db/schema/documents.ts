import { sql } from 'drizzle-orm';
import {
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import type { DocumentKindSnapshot } from './document-kinds.js';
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
 * uuid, exactly as `sourcing_projects.id` is a `projects` id. So one file has one identity
 * whichever table you reach it through, and a typed row cannot exist without the document
 * it details.
 *
 * A document does NOT name a project. It used to, through a composite FK that pinned the
 * row to a project its own org owned — which made the customer the only party who could
 * ever attach a file. That link now lives in `document_shares` below, one row per
 * audience, so a vendor or platform staff can put a file on a project without the file
 * changing hands (docs/26).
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
    // The org that owns the bytes — the uploader's own org, never the counterparty's.
    // A file belongs to exactly one org for its whole life; being shared onto someone
    // else's project does not move it (see `document_shares` below).
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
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
    // What the document IS to a person — a code and name from `global_document_kinds`,
    // frozen when the file was labelled, so a kind withdrawn later does not change what this
    // file says it is. The Documents filter matches its `code`. NULL on files no person files
    // under: box build and chat attachments, inward photos, production media.
    kindSnapshot: jsonb('kind_snapshot').$type<DocumentKindSnapshot>(),
    // For a PDF the server generates (an NCR or CAPA report, GRN labels, a delivery challan): the
    // fingerprint of what it was rendered from, so the next request can tell whether the stored
    // file is still current without rendering it. The PO and PI keep theirs on the agreement
    // instead. NULL on every uploaded file, which is never re-rendered.
    contentHash: text('content_hash'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Redundant as a key — `id` is already unique on its own — and that is exactly the
    // point: each typed file table keeps its own copy of org_id and points a COMPOSITE FK
    // at this pair, so Postgres rejects any typed row claiming an owner its document
    // doesn't have. Without this there is nothing for such an FK to reference. Mirrors
    // `uq_projects_id_org`.
    unique('uq_documents_id_org').on(t.id, t.orgId),
    // (org_id, portal_type) is every read's predicate now, not org_id alone.
    index('idx_documents_org_portal').on(t.orgId, t.portalType),
    // The Documents filter: `?kind=` matches the code frozen in the snapshot.
    index('idx_documents_kind_code').on(sql`(${t.kindSnapshot}->>'code')`),
    // Trigram GIN index for the document-list substring search (filename ILIKE '%q%').
    // A leading wildcard can't use a btree, so trigram is what makes that search
    // index-backed. One column, unlike the org list, because a file is
    // searched by the name its uploader saw and nothing else. Requires the pg_trgm
    // extension (enabled in 0023).
    index('idx_documents_filename_trgm').using('gin', sql`${t.filename} gin_trgm_ops`),
  ],
);

/**
 * document_shares — the only link between a file and a project.
 *
 * The table above is a pure library: it says who owns the bytes and nothing about who else
 * may see them. This one says "that document is placed on this project, for this audience".
 * A project's file room is therefore a read of THIS table, never of a column on `documents`
 * — `project_id` and its composite FK are gone (docs/26).
 *
 * They are gone because they made the customer the only org that could ever attach a file:
 * the pair `(project_id, org_id)` had to match `projects(id, org_id)`, so a vendor naming
 * the customer's project was rejected by the database. That was the right guarantee while a
 * project's files were the customer's alone. It stopped being right once an RFQ-shared
 * vendor and platform staff needed to put files on a project too. Chat hit the same wall
 * first and worked around it per-feature, leaving its attachments attached to no project at
 * all and reaching them through `chat_messages.attachment_document_ids`; this table is that
 * workaround made general, so the next feature does not invent a third answer.
 *
 * The audience is part of the KEY, not a flag on the file. One row grants one org one view.
 * That is what makes a competing vendor's attachment unreachable rather than merely
 * unlisted: a project with three vendors quoting the same BOM is now the normal case, and a
 * share keyed on `(document, project)` alone would show each of them the others' files.
 * Fanning out to five vendors costs five rows, which is nothing.
 *
 * Deleting a row revokes access and leaves the file in its owner's library — the thing the
 * old column could not express, since detaching there destroyed the only link.
 */
export const documentShares = pgTable(
  'document_shares',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // The shared file and the org that owns it. Neither carries an FK of its own: they are
    // both NOT NULL, so the composite below always applies — the opposite of the situation
    // in `documents`, where a nullable `project_id` let Postgres skip the composite FK
    // entirely and a separate `org_id` FK had to carry the row. A second FK here would only
    // be a duplicate constraint on the same delete path.
    documentId: uuid('document_id').notNull(),
    sharedByOrgId: uuid('shared_by_org_id').notNull(),

    // The project the file is placed on. NOT NULL on purpose: a row means exactly one
    // thing. Org-level papers — KYC, certificates — have no project and therefore no row
    // here at all; they are reached through the owner's library, as they always were.
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),

    // Who may see it, and through which face. The portal is the audience's, NOT the
    // document's: `documents.portal_type` records the OWNER's face, so a vendor's file is
    // 'vendor', and a customer reading it under its own 'customer' predicate would filter
    // the row straight out. Cross-org reads therefore scope on this column instead.
    sharedWithOrgId: uuid('shared_with_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    sharedWithPortal: portalType('shared_with_portal').notNull(),

    // Why it was shared, in the sharer's words. Optional and free-form; the file's own
    // `kindSnapshot` still says what it IS.
    note: text('note'),

    sharedByMembershipId: uuid('shared_by_membership_id').references(
      () => memberships.id,
      {
        onDelete: 'set null',
      },
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // You can only share a file you own. Pairing the document with its owner against
    // `uq_documents_id_org` is what makes `shared_by_org_id` unfalsifiable — the same trick
    // `bom_files` and `rfq_recipients` use, and the half of the old guarantee worth keeping.
    // The other half (that the SHARER may touch this project at all) cannot be an FK: the
    // vendor branch would point at `uq_rfq_recipients_project_vendor` and the customer
    // branch at `projects(id, org_id)`, and one column pair cannot reference both. It lives
    // in the service gate instead (docs/26 §6.2).
    foreignKey({
      columns: [t.documentId, t.sharedByOrgId],
      foreignColumns: [documents.id, documents.orgId],
      name: 'document_shares_document_fk',
    }).onDelete('cascade'),
    // Re-sharing the same file to the same audience is an upsert, not a duplicate.
    unique('uq_document_shares_document_project_audience').on(
      t.documentId,
      t.projectId,
      t.sharedWithOrgId,
      t.sharedWithPortal,
    ),
    // The project file room: "what has been shared with me on this project". Leading with
    // `project_id` serves the room; dropping it serves "everything shared with me", which
    // the same index answers only if the audience columns lead — hence the second one.
    index('idx_document_shares_project_audience').on(
      t.projectId,
      t.sharedWithOrgId,
      t.sharedWithPortal,
    ),
    index('idx_document_shares_audience').on(t.sharedWithOrgId, t.sharedWithPortal),
    // The owner's side: "who currently has this file".
    index('idx_document_shares_document').on(t.documentId),
  ],
);
