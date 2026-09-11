import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  chatMessages,
  chatThreadReads,
  chatThreads,
  documents,
  memberships,
  organizations,
  users,
} from '../../db/schema/index.js';
import type { ChatSide, ChatThreadKey } from './chat.types.js';

/**
 * Data access for project chat — the only place `chat_threads` / `chat_messages` /
 * `chat_thread_reads` are touched.
 *
 * Two different things are scoped here, and it matters which:
 *  - A `ChatThreadKey` names ONE thread, by the columns that kind actually uses. Entitlement to
 *    that specific thread is settled ABOVE, in the service — handing a key to this repository is
 *    itself the assertion that the check already passed.
 *  - A `ChatSide` names "my own org, on this face" — used only by the listing/badge queries, which
 *    are inherently plural (every thread that column matches) rather than about one thread.
 */

const customerOrgAlias = alias(organizations, 'chat_customer_org');
const vendorOrgAlias = alias(organizations, 'chat_vendor_org');
const platformOrgAlias = alias(organizations, 'chat_platform_org');

/** The column a `ChatSide` filters by — which org column names the caller on a `chat_threads` row. */
const sideColumn = (side: ChatSide): PgColumn => {
  switch (side.kind) {
    case 'customer':
      return chatThreads.customerOrgId;
    case 'vendor':
      return chatThreads.vendorOrgId;
    case 'platform':
      return chatThreads.platformOrgId;
  }
};

/** One resolved attachment on a message — a `documents` row's metadata, in send order. */
export type ChatMessageAttachment = {
  documentId: string;
  filename: string;
  mimeType: string;
  size: number;
  key: string;
};

/**
 * A message joined to everything the response needs: who said it (member + org names) and its
 * attachments' metadata, resolved and in send order. Names are null when the membership was
 * removed; `attachments` is `[]`, never `null`, when the message is plain text.
 */
export type ChatMessageDetailRow = {
  id: string;
  threadId: string;
  body: string | null;
  senderMembershipId: string | null;
  senderName: string | null;
  senderOrgId: string;
  senderOrgName: string | null;
  attachments: ChatMessageAttachment[];
  createdAt: Date;
};

/** A message row before its `attachment_document_ids` are resolved against `documents` — what
 *  `messageSelection` actually returns; `resolveMessageAttachments` turns this into the row
 *  above. Kept separate because resolving requires its own query (see that function's comment). */
type UnresolvedMessageRow = Omit<ChatMessageDetailRow, 'attachments'> & {
  attachmentDocumentIds: string[];
};

// Shared projection for message reads. No `documents` join here — unlike the old single-column
// design, a message can point at several attachments, so joining would multiply each message
// into one row per attachment; `resolveMessageAttachments` below resolves them separately instead.
const messageSelection = {
  id: chatMessages.id,
  threadId: chatMessages.threadId,
  body: chatMessages.body,
  senderMembershipId: chatMessages.senderMembershipId,
  senderName: users.fullName,
  senderOrgId: chatMessages.senderOrgId,
  senderOrgName: organizations.name,
  attachmentDocumentIds: chatMessages.attachmentDocumentIds,
  createdAt: chatMessages.createdAt,
};

/**
 * Resolves every row's `attachment_document_ids` against `documents` in ONE extra query (not a
 * join, not N+1 — the same "collect ids, one `WHERE id = ANY(...)`, merge in JS" idiom
 * `unreadCountsFor` below already uses), and drops the flat unresolved field for the nested
 * `attachments` array the response actually wants.
 *
 * An id that resolves to nothing (the document was deleted since) is silently left out — same
 * externally-visible behavior the old single-column `ON DELETE SET NULL` gave, just decided here
 * instead of by the database, per the tradeoff documented on `chat_messages.attachment_document_ids`
 * in db/schema/chat.ts. Order is preserved (send order), not the arbitrary order the query returns.
 *
 * The `documents` lookup is deliberately NOT predicated on org or face, unlike every query in
 * documents.repository.ts: an attachment is owned by the side that sent it, so scoping it to the
 * reader would blank out exactly the half of the conversation the reader did not write. What
 * makes that safe is that a row is only reachable through a message in a thread the service has
 * already gated — the document's own (org_id, portal_type) protects it from the DOCUMENTS
 * routes, not from its recipient here.
 */
const resolveMessageAttachments = async (
  db: DbClient,
  rows: UnresolvedMessageRow[],
): Promise<ChatMessageDetailRow[]> => {
  const ids = [...new Set(rows.flatMap((r) => r.attachmentDocumentIds))];
  const docs = ids.length
    ? await db.orm
        .select({
          id: documents.id,
          filename: documents.filename,
          mimeType: documents.filetype,
          size: documents.filesize,
          key: documents.filekey,
        })
        .from(documents)
        .where(inArray(documents.id, ids))
    : [];
  const byId = new Map(docs.map((d) => [d.id, d]));
  return rows.map(({ attachmentDocumentIds, ...rest }) => ({
    ...rest,
    attachments: attachmentDocumentIds
      .map((id) => byId.get(id))
      .filter((d): d is (typeof docs)[number] => d !== undefined)
      .map((d) => ({
        documentId: d.id,
        filename: d.filename,
        mimeType: d.mimeType,
        size: d.size,
        key: d.key,
      })),
  }));
};

/** A full `chat_threads` row plus every counterparty's name — never narrowed by kind, since the
 *  service is what knows which columns matter for a given row's `thread_kind`. */
export type ChatThreadRow = {
  id: string;
  projectId: string;
  threadKind: 'customer_vendor' | 'platform_customer' | 'platform_vendor';
  customerOrgId: string | null;
  customerOrgName: string | null;
  vendorOrgId: string | null;
  vendorOrgName: string | null;
  platformOrgId: string | null;
  platformOrgName: string | null;
  initiatedOrgId: string;
  createdAt: Date;
  updatedAt: Date;
};

const threadSelection = {
  id: chatThreads.id,
  projectId: chatThreads.projectId,
  threadKind: chatThreads.threadKind,
  customerOrgId: chatThreads.customerOrgId,
  customerOrgName: customerOrgAlias.name,
  vendorOrgId: chatThreads.vendorOrgId,
  vendorOrgName: vendorOrgAlias.name,
  platformOrgId: chatThreads.platformOrgId,
  platformOrgName: platformOrgAlias.name,
  initiatedOrgId: chatThreads.initiatedOrgId,
  createdAt: chatThreads.createdAt,
  updatedAt: chatThreads.updatedAt,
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
   * One thread by id, with its counterparty names — the authorization anchor for the
   * `:threadId`-addressed endpoints (message history, mark-read). The service checks the
   * returned row's org columns against the caller's own before allowing anything; this method
   * itself proves nothing.
   */
  findById: async (threadId: string): Promise<ChatThreadRow | undefined> => {
    const rows = await db.orm
      .select(threadSelection)
      .from(chatThreads)
      .leftJoin(customerOrgAlias, eq(customerOrgAlias.id, chatThreads.customerOrgId))
      .leftJoin(vendorOrgAlias, eq(vendorOrgAlias.id, chatThreads.vendorOrgId))
      .leftJoin(platformOrgAlias, eq(platformOrgAlias.id, chatThreads.platformOrgId))
      .where(eq(chatThreads.id, threadId))
      .limit(1);
    return rows[0];
  },

  /**
   * Every thread on a project where `side`'s column names the caller — i.e. every conversation
   * they're actually part of, both sides of it, `customer_vendor` and `platform_customer` alike
   * for a customer, `customer_vendor` and `platform_vendor` for a vendor, and so on. Includes
   * threads with nothing unread (unlike the badge below); unread counts are merged
   * in from a second query rather than a join, since a thread with zero unread messages must
   * still appear here with `unreadCount: 0` — starting the aggregate FROM chat_messages would
   * silently drop it.
   */
  listThreads: async (
    projectId: string,
    side: ChatSide,
    membershipId: string,
  ): Promise<Array<ChatThreadRow & { unreadCount: number }>> => {
    const threads = await db.orm
      .select(threadSelection)
      .from(chatThreads)
      .leftJoin(customerOrgAlias, eq(customerOrgAlias.id, chatThreads.customerOrgId))
      .leftJoin(vendorOrgAlias, eq(vendorOrgAlias.id, chatThreads.vendorOrgId))
      .leftJoin(platformOrgAlias, eq(platformOrgAlias.id, chatThreads.platformOrgId))
      .where(and(eq(chatThreads.projectId, projectId), eq(sideColumn(side), side.orgId)))
      .orderBy(desc(chatThreads.updatedAt), desc(chatThreads.id));

    if (threads.length === 0) return [];
    const counts = await unreadCountsFor(
      db,
      threads.map((t) => t.id),
      membershipId,
    );
    return threads.map((t) => ({ ...t, unreadCount: counts.get(t.id) ?? 0 }));
  },

  /**
   * Every thread on a project where `side` names the caller AND something is unread — the
   * per-project badge. Deliberately starts the aggregate FROM chat_messages rather than
   * chat_threads: a thread with nothing unread then simply never appears, for free, with no
   * separate HAVING clause and no risk of it drifting out of sync with `listThreads`'s counting
   * rule (both call the same `unreadCountsFor`).
   */
  listUnreadThreads: async (
    projectId: string,
    side: ChatSide,
    membershipId: string,
  ): Promise<Array<ChatThreadRow & { unreadCount: number }>> => {
    // Fetch the caller's candidate threads (with counterparty names) ONCE, then keep only the
    // ones the shared counter reports unread. The candidate set is bounded (a project's invited
    // vendors + the one platform thread), so pulling a few zero-unread rows here is cheaper than
    // a second trip to chat_threads to re-fetch the unread subset.
    const candidates = await db.orm
      .select(threadSelection)
      .from(chatThreads)
      .leftJoin(customerOrgAlias, eq(customerOrgAlias.id, chatThreads.customerOrgId))
      .leftJoin(vendorOrgAlias, eq(vendorOrgAlias.id, chatThreads.vendorOrgId))
      .leftJoin(platformOrgAlias, eq(platformOrgAlias.id, chatThreads.platformOrgId))
      .where(and(eq(chatThreads.projectId, projectId), eq(sideColumn(side), side.orgId)))
      .orderBy(desc(chatThreads.updatedAt), desc(chatThreads.id));
    if (candidates.length === 0) return [];

    const counts = await unreadCountsFor(
      db,
      candidates.map((t) => t.id),
      membershipId,
    );
    if (counts.size === 0) return [];

    // .filter keeps the query's order, so the unread badge stays newest-first.
    return candidates
      .filter((t) => counts.has(t.id))
      .map((t) => ({ ...t, unreadCount: counts.get(t.id)! }));
  },

  /**
   * Append a message, creating the thread if this is the first one, and read the message back
   * enriched. ONE method rather than a get-or-create the caller then follows with an insert,
   * for two reasons:
   *
   *  - Atomicity. The pair is logically one act. Split across two calls, a failed insert leaves
   *    an empty thread behind.
   *  - `updated_at` stays honest. The upsert's conflict arm IS the activity bump, so it only
   *    means "last message" for as long as every send goes through it.
   *
   * The upsert (rather than select-then-insert) is what makes a simultaneous first message from
   * both sides safe: the loser of that race joins the winner's thread instead of failing on the
   * partial unique index its kind targets.
   *
   * `initiated_org_id` is set ONLY in `values` (the insert arm), never in the conflict's `set` —
   * that asymmetry is what makes it "whoever spoke first", permanently, rather than something a
   * later reply could overwrite. In the same transaction, the sender's own `chat_thread_reads`
   * row is upserted to "now": a sender must never see their own message as unread.
   */
  appendMessage: async (
    input: {
      key: ChatThreadKey;
      customerOrgId: string | null;
      senderMembershipId: string;
      senderOrgId: string;
      body: string | null;
      attachmentDocumentIds: string[];
    },
    alsoInTransaction?: (tx: DbClient) => Promise<void>,
  ): Promise<ChatMessageDetailRow> =>
    db.transaction(async (tx) => {
      const { key } = input;
      const { target, targetWhere } = conflictTargetFor(key.kind);
      const [thread] = await tx.orm
        .insert(chatThreads)
        .values({
          projectId: key.projectId,
          customerOrgId: input.customerOrgId,
          initiatedOrgId: input.senderOrgId,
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
          attachmentDocumentIds: input.attachmentDocumentIds,
        })
        .returning({ id: chatMessages.id });

      const now = new Date();
      await tx.orm
        .insert(chatThreadReads)
        .values({
          threadId: thread.id,
          membershipId: input.senderMembershipId,
          lastReadMessageId: inserted.id,
          lastReadAt: now,
        })
        .onConflictDoUpdate({
          target: [chatThreadReads.threadId, chatThreadReads.membershipId],
          set: { lastReadMessageId: inserted.id, lastReadAt: now },
        });

      // Anything that must commit WITH the message — today, sharing its attachments onto the
      // project (see chat.service.ts `send`). It runs here, after the message exists and
      // before the read-back,
      // so a failure rolls the message back too rather than leaving a half-sent state. The
      // repository deliberately does not know what the callback does: the caller owns that
      // decision, this owns only the transaction boundary.
      if (alsoInTransaction) await alsoInTransaction(tx);

      const rows = await tx.orm
        .select(messageSelection)
        .from(chatMessages)
        .leftJoin(memberships, eq(memberships.id, chatMessages.senderMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .leftJoin(organizations, eq(organizations.id, chatMessages.senderOrgId))
        .where(eq(chatMessages.id, inserted.id))
        .limit(1);
      const [resolved] = await resolveMessageAttachments(tx, rows);
      return resolved;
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
    const [unresolved, [{ total }]] = await Promise.all([
      db.orm
        .select(messageSelection)
        .from(chatMessages)
        .leftJoin(memberships, eq(memberships.id, chatMessages.senderMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .leftJoin(organizations, eq(organizations.id, chatMessages.senderOrgId))
        .where(eq(chatMessages.threadId, threadId))
        .orderBy(dir(chatMessages.createdAt), dir(chatMessages.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(chatMessages)
        .where(eq(chatMessages.threadId, threadId)),
    ]);
    const rows = await resolveMessageAttachments(db, unresolved);
    return { rows, total };
  },

  /**
   * Advance ONE person's read cursor on a thread to its newest message right now. An upsert
   * (`ON CONFLICT` on the composite PK), so reading twice just moves it forward — there is no
   * "unread" state to restore, this is a cursor, not a log. A thread with no messages yet (can it
   * even be reached without one existing? no — but defensively) sets a null message id and
   * `last_read_at = now()` anyway, which is harmless: nothing can be older than "now" with no
   * messages to compare against.
   */
  markRead: async (threadId: string, membershipId: string): Promise<void> => {
    const [latest] = await db.orm
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(eq(chatMessages.threadId, threadId))
      .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
      .limit(1);
    const now = new Date();
    await db.orm
      .insert(chatThreadReads)
      .values({
        threadId,
        membershipId,
        lastReadMessageId: latest?.id ?? null,
        lastReadAt: now,
      })
      .onConflictDoUpdate({
        target: [chatThreadReads.threadId, chatThreadReads.membershipId],
        set: { lastReadMessageId: latest?.id ?? null, lastReadAt: now },
      });
  },
});

/**
 * Unread message counts for a set of threads, for ONE person — the shared counting rule behind
 * both `listThreads` and `listUnreadThreads`, kept in exactly one place so the two can never
 * disagree about what "unread" means. A `LEFT JOIN` to that person's own `chat_thread_reads` row
 * (not a correlated subquery — nothing else in this codebase uses one, and a join + GROUP BY says
 * the same thing) treats a thread they've never opened as `last_read_at IS NULL`, which the
 * `COALESCE` below turns into "everything counts". Own messages never count as unread to their
 * sender (`IS DISTINCT FROM`, which — unlike `<>` — treats NULL correctly if a departed member's
 * `sender_membership_id` has gone NULL: still not equal to a real membership id).
 *
 * Threads with nothing unread are absent from the returned map entirely (an empty GROUP BY
 * produces no row) — callers merge in `0` for any id not present, or, for the badge, treat
 * absence as "leave this thread out".
 */
const unreadCountsFor = async (
  db: DbClient,
  threadIds: string[],
  membershipId: string,
): Promise<Map<string, number>> => {
  if (threadIds.length === 0) return new Map();
  const rows = await db.orm
    .select({ threadId: chatMessages.threadId, unreadCount: sql<number>`count(*)::int` })
    .from(chatMessages)
    .leftJoin(
      chatThreadReads,
      and(
        eq(chatThreadReads.threadId, chatMessages.threadId),
        eq(chatThreadReads.membershipId, membershipId),
      ),
    )
    .where(
      and(
        inArray(chatMessages.threadId, threadIds),
        sql`${chatMessages.senderMembershipId} IS DISTINCT FROM ${membershipId}`,
        sql`${chatMessages.createdAt} > COALESCE(${chatThreadReads.lastReadAt}, '-infinity'::timestamptz)`,
      ),
    )
    .groupBy(chatMessages.threadId);
  return new Map(rows.map((r) => [r.threadId, r.unreadCount]));
};

export type ChatRepository = ReturnType<typeof createChatRepository>;
