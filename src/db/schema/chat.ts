import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { chatThreadKind } from './enums.js';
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
 * `customer_org_id` is set for `customer_vendor` and `platform_customer`, where the customer really
 * is a party — and NULL for `platform_vendor`, where it isn't. It used to be NOT NULL on every row
 * (kept "for FK anchoring" even where the customer wasn't a participant); that's gone, because
 * `project_id` now carries its OWN foreign key rather than depending on `customer_org_id` being
 * present to pull one in via the composite below — see that constraint's comment. `vendor_org_id` /
 * `platform_org_id` vary by kind the same way (set only for the kinds that involve that side), and
 * `initiated_org_id` records whichever org sent the FIRST message, set once and never revised —
 * never both null, never both set together with customer_org_id forming a fourth combination that
 * isn't one of the three kinds above.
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

    // Carries its OWN foreign key now (see the composite below for why that changed), so a
    // thread's project must exist regardless of which columns this row's kind happens to null out.
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // Set for customer_vendor / platform_customer; NULL for platform_vendor, where the customer
    // isn't a party. See the class comment for why this is no longer NOT NULL.
    customerOrgId: uuid('customer_org_id'),

    // Set for customer_vendor / platform_vendor; null for platform_customer (no vendor involved).
    vendorOrgId: uuid('vendor_org_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    // Set for platform_customer / platform_vendor; null for customer_vendor. The acting staff
    // member's own org (resolved from their platform membership) — not a separate "XOR" identity.
    platformOrgId: uuid('platform_org_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),

    // Whichever org sent the first message on this thread. Set once, at creation, from
    // ON CONFLICT DO NOTHING's insert values in appendMessage — never revised afterward even
    // though either side may go on to speak first in practice. Purely informational (who opened
    // this conversation), not an access-control input.
    initiatedOrgId: uuid('initiated_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    threadKind: chatThreadKind('thread_kind').notNull().default('customer_vendor'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // Bumped on every message insert, in the same transaction — so this is a genuine
    // last-activity marker, not a second copy of `created_at`. Nothing reads it yet; it is what
    // a future "threads, most recent first" inbox would sort on without a scan of the messages.
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The TENANT-PAIRING half, on top of the plain project_id FK above: when customer_org_id is
    // present, it must be paired with the right project. This alone used to be the ONLY thing
    // enforcing project_id's existence too — but Postgres MATCH SIMPLE (the default) skips a
    // composite FK entirely once any of its columns is NULL, and customer_org_id is NULL for
    // platform_vendor rows. A platform_vendor thread would then have had no constraint on
    // project_id at all. The standalone FK on the column itself is what closes that gap; this
    // composite now only ever adds the extra tenant check, never carries project existence alone.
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
 * Attachments are NOT stored here. Each is an ordinary `documents` row, owned by the sender's
 * own org and uploaded through the shared pipeline as the `chat-attachment` type. EITHER side
 * can attach one, and no longer for a subtle reason: `documents` carries no project link at all
 * since docs/26 — a file's project is a `document_shares` row — and a chat attachment writes
 * none of its own. `attachment_document_ids` below is what ties it to this conversation, and
 * reaching it THROUGH CHAT is gated by the thread rather than by a share or by the document's
 * own org — which is why the read path resolves these ids with no org predicate.
 *
 * Sending it does also place it on the thread's project, as a `document_shares` row written in
 * the same transaction as the message (see chat.service.ts `attachmentAudience`), so the
 * counterparty finds it in the file room too. That share is addressed to the thread's two
 * parties and to nobody else; the conversation, not the project, decides who sees it.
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

    // The sender's uploaded files, if any — zero or more `documents` rows, in send order. NOT
    // an FK column: Postgres cannot put a REFERENCES constraint on individual array elements, so
    // unlike everything else in this schema, a document's existence here is NOT enforced by the
    // database. That's the accepted cost of storing this as an array instead of a join table
    // (chosen deliberately over a `chat_message_attachments` table for this build). In practice
    // it's harmless: `chat.repository.ts` resolves this array against `documents` at READ time
    // (a `WHERE id = ANY(...)` lookup, not a JOIN keyed by FK), so a deleted file's id simply
    // fails to resolve and is dropped from the response — the exact same "message survives,
    // attachment quietly disappears" behavior the old single-column `ON DELETE SET NULL` gave,
    // just enforced by the read path instead of the constraint. Nothing ever scrubs a stale id
    // out of this array after a deletion; it is simply never resolved again.
    attachmentDocumentIds: uuid('attachment_document_ids')
      .array()
      .notNull()
      .default(sql`ARRAY[]::uuid[]`),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A message is something said or something sent — never neither. The service rejects an
    // empty one first; this is the backstop that keeps a blank row out of the table whatever
    // path wrote it. `array_length` on an empty array returns NULL (not 0), which reads as
    // "false" here exactly like an absent value should.
    check(
      'chat_messages_not_empty',
      sql`${t.body} IS NOT NULL OR array_length(${t.attachmentDocumentIds}, 1) > 0`,
    ),
    // The only read there is: one thread's history, in order. `id` rides along as the unique
    // tiebreaker so offset paging can't skip or duplicate when two messages share a timestamp.
    index('idx_chat_messages_thread_created').on(t.threadId, t.createdAt, t.id),
  ],
);

/**
 * chat_thread_reads — how far ONE PERSON has read into ONE thread. Per membership, not per org:
 * two members of the same vendor team can be at different points in the same conversation (Alice
 * read it, Bob hasn't), which a single flag on the org — or on the thread itself — cannot
 * represent. There is deliberately no `chat_threads.read` column of any kind for this reason.
 *
 * The row is an upsert, not append-only: reading again just moves `last_read_at` forward. It's
 * written in two places — explicitly, via the mark-read endpoint, and implicitly, on send (a
 * sender's own messages must never show as unread to themselves).
 *
 * `last_read_message_id` is redundant with `last_read_at` (whichever message was current when the
 * mark-read happened) but kept anyway: `created_at` comparisons are correct only until two
 * messages can share a timestamp at read precision, and a message id is unambiguous. Reads use
 * whichever comparison is cheaper to index; nothing depends on both being populated identically.
 */
export const chatThreadReads = pgTable(
  'chat_thread_reads',
  {
    threadId: uuid('thread_id')
      .notNull()
      .references(() => chatThreads.id, { onDelete: 'cascade' }),
    membershipId: uuid('membership_id')
      .notNull()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    // SET NULL, not cascade: the message being gone (deleted content, cleared attachment host,
    // whatever) shouldn't erase that this person had read up to it — last_read_at still holds.
    lastReadMessageId: uuid('last_read_message_id').references(() => chatMessages.id, {
      onDelete: 'set null',
    }),
    lastReadAt: timestamp('last_read_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One row per (thread, person) — the upsert target, and what makes it a real read CURSOR
    // rather than a read LOG. A second read just advances this row.
    primaryKey({ columns: [t.threadId, t.membershipId] }),
    // "Everything I've read across every thread" — not used by a query yet, but every other
    // read/write path in this table is keyed by (thread, membership), so a person-first lookup
    // needs its own index rather than relying on the primary key's leading column being thread.
    index('idx_chat_thread_reads_membership').on(t.membershipId),
  ],
);

export type ChatThreadRow = typeof chatThreads.$inferSelect;
export type ChatMessageRow = typeof chatMessages.$inferSelect;
export type ChatThreadReadRow = typeof chatThreadReads.$inferSelect;
