import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { chatThreadKind } from './enums.js';
import { documents } from './documents.js';
import { memberships, organizations } from './identity.js';
import { projects } from './projects.js';

/**
 * chat_threads — one conversation on a project. `thread_kind` says which of three relations the
 * row is:
 *
 *   customer_vendor    the project's owner and ONE vendor it was shared with (the original case)
 *   platform_customer  the project's owner and platform staff, about the project itself
 *   platform_vendor    platform staff and ONE vendor, about that vendor's participation
 *
 * A project shared with three vendors and discussed with two of them by staff can therefore have
 * up to seven threads (one customer_vendor per vendor, one platform_customer, one platform_vendor
 * per vendor staff has engaged) — each private to its pair; a vendor never learns another vendor,
 * or platform's conversation with them, exists.
 *
 * `customer_org_id` is present on EVERY kind, including `platform_vendor` where the customer isn't
 * a party at all — its job there is purely to anchor the tenant-safety FK below ("which project,
 * which tenant"), not to name a participant. `vendor_org_id` / `platform_org_id` are the columns
 * that actually vary by kind: each is set only for the kinds that involve that side (see the table
 * above), and left null otherwise — never both null, never both set together with customer_org_id
 * forming a fourth combination that isn't one of the three kinds above.
 *
 * The row is created LAZILY, by the first message. Nothing creates it on RFQ share, and a read
 * does not create one either — a thread nobody has written to simply has no row, and the service
 * answers an empty page. So the table holds conversations, not the potential for one.
 *
 * It carries no status. Whether a customer_vendor / platform_vendor thread may still be written to
 * is derived per request from `org_relationships.status` (the same live check `resolveInvitedVendor`
 * makes for RFQ), never cached here — a second copy of that answer could only drift from the one
 * that matters. `platform_customer` has no such gate: platform access to its own org's project is
 * unconditional.
 */
export const chatThreads = pgTable(
  'chat_threads',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    projectId: uuid('project_id').notNull(), // the shared projects.id (the subject)
    customerOrgId: uuid('customer_org_id').notNull(), // the CUSTOMER org (owner), denormalized

    // Set for customer_vendor / platform_vendor; null for platform_customer (no vendor involved).
    vendorOrgId: uuid('vendor_org_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    // Set for platform_customer / platform_vendor; null for customer_vendor. The acting staff
    // member's own org (resolved from their platform membership) — not a separate "XOR" identity.
    platformOrgId: uuid('platform_org_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),

    threadKind: chatThreadKind('thread_kind').notNull().default('customer_vendor'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // Bumped on every message insert, in the same transaction — so this is a genuine
    // last-activity marker, not a second copy of `created_at`. Nothing reads it yet; it is what
    // a future "threads, most recent first" inbox would sort on without a scan of the messages.
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Tenant unfalsifiable + can only hang off a project the customer owns. The customer column
    // maps to projects.org_id (names differ across the FK — legal). Mirrors po_pi_agreements.
    // Holds for every kind, per the class comment above.
    foreignKey({
      columns: [t.projectId, t.customerOrgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'chat_threads_project_fk',
    }).onDelete('cascade'),
    // One uniqueness rule per kind, each scoped to just that kind (PARTIAL indexes) rather than
    // one constraint across all three: the identifying columns differ per kind, and an ordinary
    // unique index doesn't treat NULLs as colliding — a single combined constraint would silently
    // fail to cap platform_customer at one row per (project, platform org), since every such row's
    // vendor_org_id is NULL and Postgres never considers two NULLs equal for uniqueness purposes.
    uniqueIndex('uq_chat_threads_customer_vendor')
      .on(t.projectId, t.vendorOrgId)
      .where(sql`${t.threadKind} = 'customer_vendor'`),
    uniqueIndex('uq_chat_threads_platform_customer')
      .on(t.projectId, t.platformOrgId)
      .where(sql`${t.threadKind} = 'platform_customer'`),
    uniqueIndex('uq_chat_threads_platform_vendor')
      .on(t.projectId, t.vendorOrgId, t.platformOrgId)
      .where(sql`${t.threadKind} = 'platform_vendor'`),
    // The vendor's / platform's "conversations across my projects" side.
    index('idx_chat_threads_vendor').on(t.vendorOrgId),
    index('idx_chat_threads_platform').on(t.platformOrgId),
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
