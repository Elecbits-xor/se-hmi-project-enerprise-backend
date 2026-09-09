import type { ChatMessageDetailRow, ChatThreadRow } from './chat.repository.js';
import type { ChatMessage, ChatThreadSummary } from './chat.schema.js';
import type { ChatSide } from './chat.types.js';

/**
 * Row -> response mappers for chat. Pure: the presigned URL is minted by the service and passed
 * in, because signing is I/O and a DTO must stay side-effect free — likewise `writable` here,
 * since deciding it can mean another query (the RFQ/quote checks); this only shapes what's
 * already been computed.
 */

/**
 * Whichever of a thread's org columns ISN'T the caller's own — the other party, from `side`'s
 * point of view. Safe to assume exactly one of the two remaining columns is non-null: a thread
 * is always between the caller and precisely one counterparty, per `chat_threads`'s own
 * constraints (see db/schema/chat.ts), and `side` having matched one column at all is what
 * `chat.service.ts`'s `assertThreadAccessible` already proved before this ever runs.
 */
export const counterpartyOf = (
  thread: ChatThreadRow,
  side: ChatSide,
): { orgId: string; orgName: string | null } => {
  switch (side.kind) {
    case 'customer':
      return thread.vendorOrgId
        ? { orgId: thread.vendorOrgId, orgName: thread.vendorOrgName }
        : { orgId: thread.platformOrgId!, orgName: thread.platformOrgName };
    case 'vendor':
      return thread.customerOrgId
        ? { orgId: thread.customerOrgId, orgName: thread.customerOrgName }
        : { orgId: thread.platformOrgId!, orgName: thread.platformOrgName };
    case 'platform':
      return thread.customerOrgId
        ? { orgId: thread.customerOrgId, orgName: thread.customerOrgName }
        : { orgId: thread.vendorOrgId!, orgName: thread.vendorOrgName };
  }
};

/**
 * A joined message row + its attachments' presigned URLs (same order as `row.attachments`) ->
 * the API shape. `attachments` is `[]` when the message never had a file, or when every one it
 * had has since been deleted by its sender (`resolveMessageAttachments` in chat.repository.ts
 * already dropped those ids) — either way there is nothing useful the client could do with a
 * file that no longer exists.
 */
export const toChatMessage = (
  row: ChatMessageDetailRow,
  attachmentUrls: string[],
): ChatMessage => ({
  id: row.id,
  threadId: row.threadId,
  body: row.body,
  sender: {
    membershipId: row.senderMembershipId,
    name: row.senderName,
    orgId: row.senderOrgId,
    orgName: row.senderOrgName,
  },
  attachments: row.attachments.map((a, i) => ({
    documentId: a.documentId,
    filename: a.filename,
    mimeType: a.mimeType,
    size: a.size,
    url: attachmentUrls[i],
  })),
  createdAt: row.createdAt.toISOString(),
});

/** A thread row (+ its counterparty, + a precomputed writability + unread count) -> one row of
 *  `GET /threads`. */
export const toChatThreadSummary = (
  thread: ChatThreadRow & { unreadCount: number },
  side: ChatSide,
  writable: boolean,
): ChatThreadSummary => ({
  threadId: thread.id,
  threadKind: thread.threadKind,
  counterparty: counterpartyOf(thread, side),
  writable,
  unreadCount: thread.unreadCount,
  createdAt: thread.createdAt.toISOString(),
  updatedAt: thread.updatedAt.toISOString(),
});

/** A thread row -> one row of the unread badge's `threads` array. Thinner than the summary above
 *  (no `writable`, no `threadKind`): the badge is a notification, not a place to act from — a
 *  client follows `threadId` into the real thread to do anything. No `projectId`: the endpoint
 *  is already scoped to one project. */
export const toChatUnreadBadgeThread = (
  thread: ChatThreadRow & { unreadCount: number },
  side: ChatSide,
): {
  threadId: string;
  counterparty: { orgId: string; orgName: string | null };
  unreadCount: number;
} => ({
  threadId: thread.id,
  counterparty: counterpartyOf(thread, side),
  unreadCount: thread.unreadCount,
});
