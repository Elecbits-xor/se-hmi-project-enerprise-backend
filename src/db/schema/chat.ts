import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { documents } from './documents.js';
import { memberships, organizations } from './identity.js';
import { projects } from './projects.js';

/**
 * chat_threads — one conversation between a customer and ONE of the vendors its project was
 * shared with. A project shared with three vendors therefore has up to three threads, each
 * private to its pair; neither vendor learns the other exists.
 *
 * The row is created LAZILY, by the first message. Nothing creates it on RFQ share, and a read
 * does not create one either — a thread nobody has written to simply has no row, and the service
 * answers an empty page. So the table holds conversations, not the potential for one.
 *
 * It carries no status. Whether the thread may still be written to is derived per request from
 * `org_relationships.status` (the same live check `resolveInvitedVendor` makes for RFQ), never
 * cached here — a second copy of that answer could only drift from the one that matters.
 */
export const chatThreads = pgTable(
  'chat_threads',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    projectId: uuid('project_id').notNull(), // the shared projects.id (the subject)
    customerOrgId: uuid('customer_org_id').notNull(), // the CUSTOMER org (owner), denormalized

    // The vendor on the other side of this conversation.
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // Bumped on every message insert, in the same transaction — so this is a genuine
    // last-activity marker, not a second copy of `created_at`. Nothing reads it yet; it is what
    // a future "threads, most recent first" inbox would sort on without a scan of the messages.
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Tenant unfalsifiable + can only hang off a project the customer owns. The customer column
    // maps to projects.org_id (names differ across the FK — legal). Mirrors po_pi_agreements.
    foreignKey({
      columns: [t.projectId, t.customerOrgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'chat_threads_project_fk',
    }).onDelete('cascade'),
    // One thread per (project, vendor). Also what lets the first message get-or-create the row
    // with ON CONFLICT, so two people opening the chat at once cannot make two threads.
    unique('uq_chat_threads_project_vendor').on(t.projectId, t.vendorOrgId),
    // The vendor's "conversations with my customers" side.
    index('idx_chat_threads_vendor').on(t.vendorOrgId),
    index('idx_chat_threads_project').on(t.projectId),
  ],
);

/**
 * chat_messages — one message in a thread. Append-only: there is no edit or delete in this
 * build, which is why the row carries `created_at` and no `updated_at` (every other table here
 * has both; a message deliberately does not, because nothing can change it).
 *
 * An attachment is NOT stored here. It is an ordinary `documents` row, owned by the sender's own
 * org and uploaded through the shared pipeline as the `chat-attachment` type — so it lands with
 * `project_id = NULL`, which is what lets EITHER side attach a file: `documents_project_fk` pairs
 * (project_id, org_id), so a vendor naming the customer's project would be rejected by the
 * database. This column is the join that ties the file to the conversation instead, and reaching
 * it is gated by the thread, not by the document's own org.
 */
export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    threadId: uuid('thread_id')
      .notNull()
      .references(() => chatThreads.id, { onDelete: 'cascade' }),

    // Who sent it. Set null on delete so a departed member doesn't take the conversation with
    // them — which is also why the org below is stored separately rather than resolved through
    // this: without it, a nulled membership would lose which SIDE said it.
    senderMembershipId: uuid('sender_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    senderOrgId: uuid('sender_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    body: text('body'), // null when the message is an attachment on its own

    // The sender's uploaded file, if any. SET NULL, not CASCADE or RESTRICT: deleting the file
    // must not delete what was said around it, and must not fail either — the existing
    // DELETE /uploads/chat-attachment removes `documents` rows inside a transaction, so a
    // RESTRICT here would turn that endpoint into an opaque 500 the moment a file was quoted in
    // a chat. The message survives and simply renders without an attachment.
    attachmentDocumentId: uuid('attachment_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A message is something said or something sent — never neither. The service rejects an
    // empty one first; this is the backstop that keeps a blank row out of the table whatever
    // path wrote it.
    check(
      'chat_messages_not_empty',
      sql`${t.body} IS NOT NULL OR ${t.attachmentDocumentId} IS NOT NULL`,
    ),
    // The only read there is: one thread's history, in order. `id` rides along as the unique
    // tiebreaker so offset paging can't skip or duplicate when two messages share a timestamp.
    index('idx_chat_messages_thread_created').on(t.threadId, t.createdAt, t.id),
  ],
);

export type ChatThreadRow = typeof chatThreads.$inferSelect;
export type ChatMessageRow = typeof chatMessages.$inferSelect;
