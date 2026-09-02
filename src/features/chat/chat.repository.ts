import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  chatMessages,
  chatThreads,
  documents,
  memberships,
  organizations,
  users,
} from '../../db/schema/index.js';
import type { ChatThreadKey } from './chat.types.js';

/**
 * Data access for project chat — the only place `chat_threads` / `chat_messages` are touched.
 *
 * Scoping here is by THREAD, not by org, which is the one thing to understand before reading on.
 * A thread is inherently two-sided: whichever pair `key.kind` names both belong in it. So these
 * queries take a `ChatThreadKey` (or, once resolved, a thread id) and do not re-filter by the
 * caller's org — entitlement is settled ABOVE, in the service, by the RFQ share, the live
 * relationship, and — for platform — project ownership. Handing a key to this repository is
 * itself the assertion that the check already passed.
 */

/**
 * A message joined to everything the response needs: who said it (member + org names) and, when
 * one is attached, the document's metadata. Names are null when the membership was removed;
 * the attachment columns are null when the message is plain text.
 */
export type ChatMessageDetailRow = {
  id: string;
  threadId: string;
  body: string | null;
  senderMembershipId: string | null;
  senderName: string | null;
  senderOrgId: string;
  senderOrgName: string | null;
  attachmentDocumentId: string | null;
  attachmentFilename: string | null;
  attachmentMimeType: string | null;
  attachmentSize: number | null;
  attachmentKey: string | null;
  createdAt: Date;
};

// Shared projection for both reads. The `documents` join is deliberately NOT predicated on
// org or face, unlike every query in documents.repository.ts: an attachment is owned by the
// side that sent it, so scoping it to the reader would blank out exactly the half of the
// conversation the reader did not write. What makes that safe is that the row is unreachable
// except through a message in a thread the service has already gated — the document's own
// (org_id, portal_type) is protecting it from the DOCUMENTS routes, not from its recipient.
const messageSelection = {
  id: chatMessages.id,
  threadId: chatMessages.threadId,
  body: chatMessages.body,
  senderMembershipId: chatMessages.senderMembershipId,
  senderName: users.fullName,
  senderOrgId: chatMessages.senderOrgId,
  senderOrgName: organizations.name,
  attachmentDocumentId: chatMessages.attachmentDocumentId,
  attachmentFilename: documents.filename,
  attachmentMimeType: documents.filetype,
  attachmentSize: documents.filesize,
  attachmentKey: documents.filekey,
  createdAt: chatMessages.createdAt,
};

/**
 * The WHERE that finds a thread by its key. One arm per kind, matching the column(s) that kind
 * actually uses (see chat.types.ts) plus `thread_kind` itself — the kind is part of the identity,
 * not just a label, since e.g. a `platform_vendor` row and a `customer_vendor` row can share the
 * same `(project_id, vendor_org_id)` pair and must never be confused for one thread.
 */
const threadWhere = (key: ChatThreadKey): SQL | undefined => {
  switch (key.kind) {
    case 'customer_vendor':
      return and(
        eq(chatThreads.projectId, key.projectId),
        eq(chatThreads.threadKind, 'customer_vendor'),
        eq(chatThreads.vendorOrgId, key.vendorOrgId),
      );
    case 'platform_customer':
      return and(
        eq(chatThreads.projectId, key.projectId),
        eq(chatThreads.threadKind, 'platform_customer'),
        eq(chatThreads.platformOrgId, key.platformOrgId),
      );
    case 'platform_vendor':
      return and(
        eq(chatThreads.projectId, key.projectId),
        eq(chatThreads.threadKind, 'platform_vendor'),
        eq(chatThreads.vendorOrgId, key.vendorOrgId),
        eq(chatThreads.platformOrgId, key.platformOrgId),
      );
  }
};

/**
 * The `ON CONFLICT` target for a key's kind — the columns and partial-index predicate that match
 * one of the three `uq_chat_threads_*` indexes in db/schema/chat.ts. Postgres requires the
 * inserting statement to name the SAME predicate as the partial index it's targeting, which is
 * `targetWhere` below; get this wrong and the insert 23505s on the wrong index (or matches none
 * and just fails to upsert).
 */
const conflictTargetFor = (
  kind: ChatThreadKey['kind'],
): { target: PgColumn[]; targetWhere: SQL } => {
  switch (kind) {
    case 'customer_vendor':
      return {
        target: [chatThreads.projectId, chatThreads.vendorOrgId],
        targetWhere: sql`${chatThreads.threadKind} = 'customer_vendor'`,
      };
    case 'platform_customer':
      return {
        target: [chatThreads.projectId, chatThreads.platformOrgId],
        targetWhere: sql`${chatThreads.threadKind} = 'platform_customer'`,
      };
    case 'platform_vendor':
      return {
        target: [
          chatThreads.projectId,
          chatThreads.vendorOrgId,
          chatThreads.platformOrgId,
        ],
        targetWhere: sql`${chatThreads.threadKind} = 'platform_vendor'`,
      };
  }
};

export const createChatRepository = (db: DbClient) => ({
  /**
   * The thread for a key, or undefined when nobody has written yet. A read uses this rather than
   * `appendMessage`'s upsert on purpose: opening a chat box must not create a conversation, so an
   * empty thread stays absent from the table until someone speaks.
   */
  findThread: async (key: ChatThreadKey): Promise<{ id: string } | undefined> => {
    const rows = await db.orm
      .select({ id: chatThreads.id })
      .from(chatThreads)
      .where(threadWhere(key))
      .limit(1);
    return rows[0];
  },

  /**
   * Append a message, creating the thread if this is the first one, and read the message back
   * enriched. ONE method rather than a get-or-create the caller then follows with an insert,
   * for two reasons:
   *
   *  - Atomicity. The pair is logically one act. Split across two calls, a failed insert leaves
   *    an empty thread behind.
   *  - `updated_at` stays honest. The upsert's conflict arm IS the activity bump, so it only
   *    means "last message" for as long as every send goes through it. Folding the two together
   *    removes the chance of a later caller "optimising" to create-only-when-missing and
   *    silently turning the column back into a copy of `created_at`.
   *
   * The upsert (rather than select-then-insert) is what makes a simultaneous first message from
   * both sides safe: the loser of that race joins the winner's thread instead of failing on the
   * partial unique index its kind targets.
   */
  appendMessage: async (input: {
    key: ChatThreadKey;
    customerOrgId: string;
    senderMembershipId: string;
    senderOrgId: string;
    body: string | null;
    attachmentDocumentId: string | null;
  }): Promise<ChatMessageDetailRow> =>
    db.transaction(async (tx) => {
      const { key } = input;
      const { target, targetWhere } = conflictTargetFor(key.kind);
      const [thread] = await tx.orm
        .insert(chatThreads)
        .values({
          projectId: key.projectId,
          customerOrgId: input.customerOrgId,
          threadKind: key.kind,
          vendorOrgId: 'vendorOrgId' in key ? key.vendorOrgId : null,
          platformOrgId: 'platformOrgId' in key ? key.platformOrgId : null,
        })
        .onConflictDoUpdate({ target, targetWhere, set: { updatedAt: new Date() } })
        .returning({ id: chatThreads.id });

      const [inserted] = await tx.orm
        .insert(chatMessages)
        .values({
          threadId: thread.id,
          senderMembershipId: input.senderMembershipId,
          senderOrgId: input.senderOrgId,
          body: input.body,
          attachmentDocumentId: input.attachmentDocumentId,
        })
        .returning({ id: chatMessages.id });

      const rows = await tx.orm
        .select(messageSelection)
        .from(chatMessages)
        .leftJoin(memberships, eq(memberships.id, chatMessages.senderMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .leftJoin(organizations, eq(organizations.id, chatMessages.senderOrgId))
        .leftJoin(documents, eq(documents.id, chatMessages.attachmentDocumentId))
        .where(eq(chatMessages.id, inserted.id))
        .limit(1);
      return rows[0];
    }),

  /**
   * A page of one thread's messages plus the total, so the caller can build the envelope
   * without a second count of its own. Ordered oldest-first by default — a conversation reads
   * downward — with `id` as the unique tiebreaker so offset paging can't skip or duplicate when
   * two messages share a timestamp.
   */
  listMessages: async (
    threadId: string,
    opts: { sort: 'asc' | 'desc'; limit: number; offset: number },
  ): Promise<{ rows: ChatMessageDetailRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select(messageSelection)
        .from(chatMessages)
        .leftJoin(memberships, eq(memberships.id, chatMessages.senderMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .leftJoin(organizations, eq(organizations.id, chatMessages.senderOrgId))
        .leftJoin(documents, eq(documents.id, chatMessages.attachmentDocumentId))
        .where(eq(chatMessages.threadId, threadId))
        .orderBy(dir(chatMessages.createdAt), dir(chatMessages.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(chatMessages)
        .where(eq(chatMessages.threadId, threadId)),
    ]);
    return { rows, total };
  },
});

export type ChatRepository = ReturnType<typeof createChatRepository>;
