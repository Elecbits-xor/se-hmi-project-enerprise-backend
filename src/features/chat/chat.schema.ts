import { z } from '../../shared/zod.js';

/**
 * Project-chat schemas. Request + response are Zod so the docs and the TS types can't drift.
 *
 * Sending is plain JSON, not multipart: a file is uploaded FIRST through the shared pipeline
 * (`POST /uploads/chat-attachment`), and the message references the key it got back. That keeps
 * `validateBody` usable here — multer parses the body, so a multipart route can't validate with
 * middleware and has to check its text fields by hand (see upload.controller.ts).
 */

// --- Requests ---------------------------------------------------------------

/** Longer than a chat line needs, short enough that a message stays a message. */
export const MAX_BODY_LENGTH = 4000;

/** Bounds how many files one message can carry — nothing did before this, when there was only
 *  ever one. Each key triggers its own ownership lookup and presign, so an unbounded list is a
 *  real cost per message, not just a UI concern. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 5;

/**
 * Send a message: text, attachments, or both — but not neither. `type` names which relation
 * this message belongs to; `counterpartyOrgId` names the specific org on the other end, when
 * there's more than one it could be (a project can have several invited vendors) — the service
 * rejects it as missing, or ignores it, per (portal, type) pair; see chat.service.ts's
 * `resolveSendTarget` functions for exactly which combinations require it.
 *
 * Each attachment is named by the S3 key returned from its upload, which the service resolves
 * back to a `documents` row owned by the SENDER before it will accept it. `attachmentKeys` is
 * empty-or-absent for a text-only message, never an array containing an empty string.
 */
export const sendChatMessageSchema = z
  .object({
    type: z.enum(['customer', 'vendor', 'platform']),
    counterpartyOrgId: z.string().uuid().optional(),
    body: z.string().trim().min(1).max(MAX_BODY_LENGTH).optional(),
    attachmentKeys: z
      .array(z.string().trim().min(1))
      .max(MAX_ATTACHMENTS_PER_MESSAGE)
      .optional(),
  })
  .strict()
  .refine((v) => !!v.body || (v.attachmentKeys && v.attachmentKeys.length > 0), {
    message: 'A message must have text or an attachment',
    path: ['body'],
  })
  .openapi('SendChatMessage');
export type SendChatMessageInput = z.infer<typeof sendChatMessageSchema>;

/**
 * Customer-tree send. On this face the counterparty is always another org the customer must name
 * — an invited `vendor` or `platform` — so `type` is narrowed to those two and `counterpartyOrgId`
 * is REQUIRED (unlike the shared schema above, whose optionality serves the vendor/platform trees
 * where the counterparty can be the single project owner). This makes "missing/other-portal target"
 * a clean 400 at the boundary; the service still re-checks (its guards defend every portal).
 */
export const sendCustomerChatMessageSchema = z
  .object({
    type: z.enum(['vendor', 'platform']),
    counterpartyOrgId: z.string().uuid(),
    body: z.string().trim().min(1).max(MAX_BODY_LENGTH).optional(),
    attachmentKeys: z
      .array(z.string().trim().min(1))
      .max(MAX_ATTACHMENTS_PER_MESSAGE)
      .optional(),
  })
  .strict()
  .refine((v) => !!v.body || (v.attachmentKeys && v.attachmentKeys.length > 0), {
    message: 'A message must have text or an attachment',
    path: ['body'],
  })
  .openapi('SendCustomerChatMessage');
export type SendCustomerChatMessageInput = z.infer<typeof sendCustomerChatMessageSchema>;

/**
 * List query for a thread's history. Defaults to OLDEST-first, unlike the other list endpoints
 * in this codebase — a conversation reads downward, so `asc` is the natural page-one view.
 */
export const chatListQuerySchema = z.object({
  sort: z.enum(['asc', 'desc']).default('asc'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ChatListQuery = z.infer<typeof chatListQuerySchema>;

// --- Responses --------------------------------------------------------------

/** Who sent a message. `membershipId`/`name` go null once that member leaves the org; the org
 *  itself is stored on the message, so which SIDE spoke always survives. */
const chatSenderSchema = z.object({
  membershipId: z.string().uuid().nullable(),
  name: z.string().nullable(),
  orgId: z.string().uuid(),
  orgName: z.string().nullable(),
});

/** One attached file. `url` is a short-lived presigned GET, minted per request — never the S3
 *  key, which is internal. */
const chatAttachmentSchema = z.object({
  documentId: z.string().uuid(),
  filename: z.string(),
  mimeType: z.string(),
  size: z.number().int(),
  url: z.string(),
});

export const chatMessageSchema = z
  .object({
    id: z.string().uuid(),
    threadId: z.string().uuid(),
    body: z.string().nullable(),
    sender: chatSenderSchema,
    // Empty, never null, when the message is plain text OR when every attached file has since
    // been deleted by its sender — either way there is simply nothing to list.
    attachments: z.array(chatAttachmentSchema),
    createdAt: z.string(),
  })
  .openapi('ChatMessage');
export type ChatMessage = z.infer<typeof chatMessageSchema>;

/**
 * A page of a thread's history.
 *
 * `writable` is the whole read/write split in one field: false once the underlying relation is
 * no longer live (the org relationship has been severed). Quote status plays no part in this —
 * chat opens the moment the RFQ is shared. History stays readable regardless; the client
 * disables its composer on this rather than discovering the block by posting.
 */
export const chatMessageListSchema = z
  .object({
    items: z.array(chatMessageSchema),
    writable: z.boolean(),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('ChatMessageList');
export type ChatMessageList = z.infer<typeof chatMessageListSchema>;

/** Who's on the other end of a thread, from the caller's own point of view — never the caller's
 *  own org, always resolved dynamically from whichever of the thread's org columns isn't theirs. */
const chatCounterpartySchema = z.object({
  orgId: z.string().uuid(),
  orgName: z.string().nullable(),
});

/** One row in a project's thread list. Deliberately thin — no message preview, no last-message
 *  text — a client wanting more opens the thread via its `threadId`. */
export const chatThreadSummarySchema = z
  .object({
    threadId: z.string().uuid(),
    threadKind: z.enum(['customer_vendor', 'platform_customer', 'platform_vendor']),
    counterparty: chatCounterpartySchema,
    writable: z.boolean(),
    unreadCount: z.number().int(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('ChatThreadSummary');
export type ChatThreadSummary = z.infer<typeof chatThreadSummarySchema>;

export const chatThreadListSchema = z
  .object({ threads: z.array(chatThreadSummarySchema) })
  .openapi('ChatThreadList');
export type ChatThreadList = z.infer<typeof chatThreadListSchema>;

/**
 * The unread badge for one project. `unreadCount` at the top level counts CONVERSATIONS with
 * something unread, not messages — five unread messages in one thread still reads `1`, since the
 * badge answers "how many people are waiting on you", not "how much is there to read". Only
 * threads with at least one unread message appear in `threads` at all. No `projectId` per thread
 * here — the endpoint is already scoped to one project, unlike `ChatThreadSummary`'s `threadId`
 * which stands alone.
 */
export const chatUnreadBadgeSchema = z
  .object({
    unreadCount: z.number().int(),
    threads: z.array(
      z.object({
        threadId: z.string().uuid(),
        counterparty: chatCounterpartySchema,
        unreadCount: z.number().int(),
      }),
    ),
  })
  .openapi('ChatUnreadBadge');
export type ChatUnreadBadge = z.infer<typeof chatUnreadBadgeSchema>;
