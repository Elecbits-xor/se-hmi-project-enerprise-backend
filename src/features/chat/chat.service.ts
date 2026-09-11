import createError from 'http-errors';
import type { PortalType } from '../../shared/constants/constants.js';
import { presignGetUrl } from '../../shared/s3.js';
import type { IdentityRepository } from '../auth/identity.repository.js';
import type { DocumentsRepository } from '../documents/documents.repository.js';
import type { DocumentsService } from '../documents/documents.service.js';
import type { ProjectsRepository } from '../projects/projects.repository.js';
import type { RfqService } from '../rfq/rfq.service.js';
import { UPLOAD_CONFIGS } from '../uploads/upload.config.js';
import {
  toChatMessage,
  toChatThreadSummary,
  toChatUnreadBadgeThread,
} from './chat.dto.js';
import type {
  ChatMessageDetailRow,
  ChatRepository,
  ChatThreadRow,
} from './chat.repository.js';
import type {
  ChatListQuery,
  ChatMessage,
  ChatMessageList,
  ChatThreadSummary,
  ChatUnreadBadge,
  SendChatMessageInput,
} from './chat.schema.js';
import type { ChatSide, ChatThreadKey } from './chat.types.js';

/**
 * Project-chat business logic. A project can host three relations (see db/schema/chat.ts's
 * `thread_kind`): customer<->vendor, platform<->customer, platform<->vendor. Every relation
 * shares one read/write split:
 *
 *  - READING is never revoked. Once a conversation exists, both sides keep it. A vendor removed
 *    by the customer still sees what was said — deleting history is not what "remove vendor"
 *    means. The same holds for platform<->vendor once the vendor relationship dies.
 *  - WRITING requires the relation to be live right now — for the two vendor-involving kinds,
 *    the same `org_relationships` row the RFQ gate reads, checked per request rather than cached.
 *    Being shared is enough to write: chat opens the moment the RFQ is sent, before the vendor
 *    has quoted anything (`rfq_recipients.status` still `pending`) — quote status plays no part
 *    in writability. `platform_customer` has no such gate: platform's access to its own org's
 *    project is unconditional, since it isn't invited the way a vendor is.
 *
 * Three families of endpoint sit on top of that split, all reusable across every relation because
 * none of them needs to know WHICH relation a thread is once they have its row:
 *  - `listThreads` / `unreadBadge` — plural, scoped by `ChatSide` (my own org, on this face).
 *  - `getMessages` / `markRead` — singular, scoped by an explicit `threadId` the caller already
 *    has (from a prior `listThreads` call); authorized by checking the thread's own org columns
 *    against the caller's side, not by re-deriving the relation from scratch.
 *  - `sendAsCustomer` / `sendAsVendor` / `sendAsPlatform` — the one place genuine per-portal
 *    branching survives, because inferring WHICH relation a new message belongs to (from `type` +
 *    an optional `counterpartyOrgId`) is inherently portal-specific: a vendor can infer "the
 *    customer" (there's only one per project) where a customer cannot (there may be several
 *    vendors) infer "the vendor" without being told which.
 */

/** Chat attachments are uploaded as their own type, so their keys carry its prefix. Derived from
 *  the config rather than written out, so a change to the prefix can't leave this behind. */
const ATTACHMENT_PREFIX = `${UPLOAD_CONFIGS['chat-attachment'].keyPrefix}/`;

/** What a chat-borne share is labelled with in the file room, so a file that arrived through a
 *  conversation is distinguishable from one somebody placed on the project deliberately. */
const CHAT_SHARE_NOTE = 'Shared in chat';

/**
 * Who a message's attachments are shared with: the thread's two parties, and nobody else.
 *
 * This is the anti-leak rule, and it is a rule about the AUDIENCE, not the project.
 * A `customer_vendor` thread is unique per (project, vendor org), so deriving the audience from
 * the thread key means a file sent to one vendor can never surface in another vendor's file
 * room — whereas "share it with the project" would hand every vendor on the RFQ a copy. The
 * project is where the file lands; the counterparty is who may see it.
 *
 * The sender is in the list too, so the file also appears in their OWN room: with no
 * `documents.project_id` left, a self-share is the only thing that puts a file on a project at
 * all (docs/26 §2.2), and without it the uploader could not see what they just sent.
 *
 * `undefined` for the platform kinds — platform is never an audience (docs/26 D6), and staff
 * cannot attach a file in the first place (see `sendAsPlatform`).
 */
const attachmentAudience = (ctx: {
  key: ChatThreadKey;
  customerOrgId: string | null;
  senderOrgId: string;
}): string[] | undefined => {
  // `customerOrgId` is always set for this kind; the guard is for the type, not for a real case.
  if (ctx.key.kind !== 'customer_vendor' || !ctx.customerOrgId) return undefined;
  const counterparty =
    ctx.senderOrgId === ctx.customerOrgId ? ctx.key.vendorOrgId : ctx.customerOrgId;
  return [ctx.senderOrgId, counterparty];
};

export const createChatService = (deps: {
  repo: ChatRepository;
  documents: Pick<DocumentsRepository, 'findByKey'>;
  // Only `shareFromChat`, and only for attachments: chat never reads the document store,
  // never lists it, and never revokes. Narrowing it here is what keeps that true.
  documentSharing: Pick<DocumentsService, 'shareFromChat'>;
  projects: Pick<ProjectsRepository, 'findByIdWithType'>;
  identity: Pick<IdentityRepository, 'hasPlatformMembership'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor' | 'resolveSharedVendorRead'>;
}) => {
  const { repo, documents, documentSharing, projects, identity, rfq } = deps;

  // --- shared building blocks, reused by every relation and every endpoint family ------------

  /**
   * `resolveSharedVendorRead`, collapsed to a single 403 — the shape every send path actually
   * wants, since a write either proceeds or throws one specific error. Reused verbatim by
   * `writabilityForThread` (reads), every `sendAs*` (writes), and both platform-side entry
   * points, so no two call sites can disagree about what "writable" means for a vendor. Throws
   * 404 if the vendor was never shared this project at all — same shape as every other gate in
   * this codebase for that condition.
   */
  const assertVendorWritable = async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<string> => {
    const { customerOrgId, writable } = await rfq.resolveSharedVendorRead(
      projectId,
      vendorOrgId,
    );
    if (!writable) {
      throw createError(403, 'This vendor relationship is no longer active', {
        code: 'CHAT_ACCESS_REVOKED',
      });
    }
    return customerOrgId;
  };

  /** Whether an ALREADY-RESOLVED thread row may currently be written to. `platform_customer` is
   *  unconditional; the other two kinds always have a `vendorOrgId` (see db/schema/chat.ts) and
   *  reduce to the same vendor check either way. */
  const writabilityForThread = async (thread: ChatThreadRow): Promise<boolean> => {
    if (thread.threadKind === 'platform_customer') return true;
    try {
      const { writable } = await rfq.resolveSharedVendorRead(
        thread.projectId,
        thread.vendorOrgId!,
      );
      return writable;
    } catch (err) {
      // `resolveSharedVendorRead` 404s when the RFQ share is GONE (recipient row deleted), which is
      // correct where it gates access — but here we only want the flag. A thread that outlived its
      // share is simply not writable; swallow ONLY that 404 (rethrow everything else, so a real
      // failure still surfaces as a 500 instead of a silently-disabled reply box) so one dead
      // thread can't error the whole thread list.
      if (createError.isHttpError(err) && err.status === 404) return false;
      throw err;
    }
  };

  /**
   * Confirm a `counterpartyOrgId` naming "platform" actually holds platform access, whichever
   * portal is asking. Chat-only, mirroring `resolveInvitedVendor`'s "prove it, don't trust it":
   * without this a customer or vendor could address a `platform_customer`/`platform_vendor`
   * thread to any org they can guess, recording an ordinary company as "the platform" side.
   */
  const assertPlatformOrg = async (platformOrgId: string): Promise<void> => {
    if (!(await identity.hasPlatformMembership(platformOrgId))) {
      throw createError(404, 'Project not found');
    }
  };

  /**
   * The project must belong to `orgId` — the customer's own ownership check, and (on the
   * platform tree) the proof that `:orgId` in the path names a real project owner before any
   * thread on it is touched. Same 404 wording as everywhere else that hides "wrong org" behind
   * "doesn't exist".
   */
  const assertOwnsProject = async (orgId: string, projectId: string): Promise<void> => {
    if (!(await projects.findByIdWithType(orgId, projectId))) {
      throw createError(404, 'Project not found');
    }
  };

  /**
   * The one place `:threadId`-addressed endpoints (message history, mark-read) prove the caller
   * belongs to a thread. Fetches it, then checks two things — both 404ing identically to a thread
   * that doesn't exist, so neither can be used to enumerate anything:
   *   - the thread hangs off the `projectId` in the path (the route is project-scoped, so a
   *     thread reached under the wrong project's URL is treated as not found — a caller can't use
   *     one of their projects' URLs to read a thread that belongs to another of their projects);
   *   - the ONE org column `side` corresponds to matches `side.orgId` (including a column that's
   *     null for this thread's kind, e.g. a customer probing a `platform_vendor` thread).
   */
  const assertThreadAccessible = async (
    side: ChatSide,
    projectId: string,
    threadId: string,
  ): Promise<ChatThreadRow> => {
    const thread = await repo.findById(threadId);
    if (!thread) throw createError(404, 'Thread not found');
    if (thread.projectId !== projectId) throw createError(404, 'Thread not found');
    const mine =
      side.kind === 'customer'
        ? thread.customerOrgId
        : side.kind === 'vendor'
          ? thread.vendorOrgId
          : thread.platformOrgId;
    if (mine !== side.orgId) throw createError(404, 'Thread not found');
    return thread;
  };

  /**
   * `assertThreadAccessible`'s plural counterpart: does `side` even belong on THIS PROJECT at
   * all, before listing whichever threads it's party to. Platform additionally needs
   * `targetOrgId` (the project's owner, from the path) since a platform `side` names the
   * resolved platform org, not the project — there's nothing to check ownership of otherwise.
   */
  const assertProjectAccessibleTo = async (
    side: ChatSide,
    projectId: string,
    targetOrgId?: string,
  ): Promise<void> => {
    switch (side.kind) {
      case 'customer':
        return assertOwnsProject(side.orgId, projectId);
      case 'vendor':
        // Throws 404 if never shared. The relationship/quote status doesn't matter for LISTING —
        // reading is never revoked — so the result is discarded; only its throw is wanted here.
        await rfq.resolveSharedVendorRead(projectId, side.orgId);
        return;
      case 'platform':
        return assertOwnsProject(targetOrgId!, projectId);
    }
  };

  /**
   * Resolve ONE `attachmentKey` the sender claims, to the `documents` row it names.
   *
   * Two checks, both load-bearing. The key must sit under the chat-attachment prefix, so a
   * sender cannot quote one of their OTHER files — a KYC paper, a BOM — and have chat hand it
   * to the counterparty; only files uploaded for a conversation may travel through one. And the
   * lookup is scoped to the sender's own (org, face), which is what proves the file is theirs:
   * another org's key, or their other face's, reads as absent and 404s identically, so nothing
   * is revealed either way.
   *
   * This check is the ONLY thing standing between a message and someone else's document —
   * `chat_messages.attachment_document_ids` carries no FK at all (see db/schema/chat.ts: an
   * array column can't reference another table), so unlike the old single-column design, the
   * database enforces neither ownership NOR existence here. Do not remove it.
   */
  const resolveAttachment = async (
    senderOrgId: string,
    senderPortalType: PortalType,
    attachmentKey: string,
  ): Promise<string> => {
    if (!attachmentKey.startsWith(ATTACHMENT_PREFIX)) {
      throw createError(400, 'That file is not a chat attachment', {
        code: 'CHAT_ATTACHMENT_INVALID',
      });
    }
    const doc = await documents.findByKey(senderOrgId, senderPortalType, attachmentKey);
    if (!doc) {
      throw createError(404, 'Attachment not found', {
        code: 'CHAT_ATTACHMENT_NOT_FOUND',
      });
    }
    return doc.id;
  };

  /** Every claimed key, deduped then resolved in parallel — same per-key checks as
   *  `resolveAttachment`, just looped. Deduped first (a client repeating a key must not attach the
   *  same file twice), keeping first-occurrence order, which the `Set` preserves; that order flows
   *  through to `repo.appendMessage` as send order. */
  const resolveAttachments = (
    senderOrgId: string,
    senderPortalType: PortalType,
    attachmentKeys: string[],
  ): Promise<string[]> =>
    Promise.all(
      [...new Set(attachmentKeys)].map((key) =>
        resolveAttachment(senderOrgId, senderPortalType, key),
      ),
    );

  /** Mint a short-lived download URL for each of a message's attachments, in parallel. Signing is
   *  per file, so a page of history costs one presign per attached file. */
  const withAttachmentUrls = async (row: ChatMessageDetailRow): Promise<ChatMessage> =>
    toChatMessage(
      row,
      await Promise.all(row.attachments.map((a) => presignGetUrl(a.key))),
    );

  /** Shared tail of every send path: resolve any attachments, then append. Every relation-specific
   *  function above this line exists only to work out what these five fields should be. */
  const send = async (
    ctx: {
      key: ChatThreadKey;
      customerOrgId: string | null;
      senderOrgId: string;
      senderPortalType: PortalType;
      membershipId: string;
    },
    input: SendChatMessageInput,
  ): Promise<ChatMessage> => {
    const attachmentDocumentIds = await resolveAttachments(
      ctx.senderOrgId,
      ctx.senderPortalType,
      input.attachmentKeys ?? [],
    );

    // Only when something was actually attached: a plain text message must not touch the
    // document store at all, let alone pay for the audience lookup.
    const audienceOrgIds =
      attachmentDocumentIds.length > 0 ? attachmentAudience(ctx) : undefined;

    const row = await repo.appendMessage(
      {
        key: ctx.key,
        customerOrgId: ctx.customerOrgId,
        senderMembershipId: ctx.membershipId,
        senderOrgId: ctx.senderOrgId,
        body: input.body ?? null,
        attachmentDocumentIds,
      },
      // Placing the attachments on the project, in the same transaction as the message, so the
      // counterparty finds them in the project's file room and not only in the conversation.
      // The audience came from the thread, never from the request — see `attachmentAudience`.
      audienceOrgIds
        ? (tx) =>
            documentSharing.shareFromChat(
              {
                orgId: ctx.senderOrgId,
                portalType: ctx.senderPortalType,
                membershipId: ctx.membershipId,
              },
              {
                documentIds: attachmentDocumentIds,
                projectId: ctx.key.projectId,
                audienceOrgIds,
                note: CHAT_SHARE_NOTE,
              },
              tx,
            )
        : undefined,
    );
    return withAttachmentUrls(row);
  };

  const invalidType = (portal: string, allowed: readonly string[]) =>
    createError(400, `type must be one of: ${allowed.join(', ')} on the ${portal} tree`, {
      code: 'CHAT_INVALID_TYPE',
    });

  const counterpartyRequired = () =>
    createError(400, 'counterpartyOrgId is required for this message type', {
      code: 'CHAT_COUNTERPARTY_REQUIRED',
    });

  // --- threads / messages / read, generic across all three portals --------------------------

  const listThreads = async (
    side: ChatSide,
    projectId: string,
    membershipId: string,
    targetOrgId?: string,
  ): Promise<{ threads: ChatThreadSummary[] }> => {
    await assertProjectAccessibleTo(side, projectId, targetOrgId);
    const rows = await repo.listThreads(projectId, side, membershipId);
    const threads = await Promise.all(
      rows.map(async (t) => toChatThreadSummary(t, side, await writabilityForThread(t))),
    );
    return { threads };
  };

  const getMessages = async (
    side: ChatSide,
    projectId: string,
    threadId: string,
    query: ChatListQuery,
  ): Promise<ChatMessageList> => {
    const thread = await assertThreadAccessible(side, projectId, threadId);
    const [writable, { rows, total }] = await Promise.all([
      writabilityForThread(thread),
      repo.listMessages(threadId, query),
    ]);
    return {
      items: await Promise.all(rows.map(withAttachmentUrls)),
      writable,
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  const markRead = async (
    side: ChatSide,
    projectId: string,
    threadId: string,
    membershipId: string,
  ): Promise<void> => {
    await assertThreadAccessible(side, projectId, threadId);
    await repo.markRead(threadId, membershipId);
  };

  const unreadBadge = async (
    side: ChatSide,
    projectId: string,
    membershipId: string,
    targetOrgId?: string,
  ): Promise<ChatUnreadBadge> => {
    await assertProjectAccessibleTo(side, projectId, targetOrgId);
    const rows = await repo.listUnreadThreads(projectId, side, membershipId);
    return {
      unreadCount: rows.length,
      threads: rows.map((t) => toChatUnreadBadgeThread(t, side)),
    };
  };

  // --- sending, the one place per-portal inference logic survives -----------------------------
  // Which relation a NEW message belongs to depends on (portal, type), and whether
  // `counterpartyOrgId` is even needed follows from how many candidates that pair could mean:
  //
  //   portal    type       counterpartyOrgId
  //   customer  vendor     required   (several vendors possible)
  //   customer  platform   required   (validated via assertPlatformOrg, same as before)
  //   vendor    customer   ignored    (exactly one — the project's owner)
  //   vendor    platform   required
  //   platform  customer   ignored    (it's :orgId — the target already proven to own the project)
  //   platform  vendor     required   (several vendors possible)

  const sendAsCustomer = async (
    ctx: { customerOrgId: string; membershipId: string },
    projectId: string,
    input: SendChatMessageInput,
  ): Promise<ChatMessage> => {
    await assertOwnsProject(ctx.customerOrgId, projectId);

    if (input.type === 'vendor') {
      if (!input.counterpartyOrgId) throw counterpartyRequired();
      const vendorOrgId = input.counterpartyOrgId;
      await assertVendorWritable(projectId, vendorOrgId);
      return send(
        {
          key: { kind: 'customer_vendor', projectId, vendorOrgId },
          customerOrgId: ctx.customerOrgId,
          senderOrgId: ctx.customerOrgId,
          senderPortalType: 'customer',
          membershipId: ctx.membershipId,
        },
        input,
      );
    }
    if (input.type === 'platform') {
      if (!input.counterpartyOrgId) throw counterpartyRequired();
      const platformOrgId = input.counterpartyOrgId;
      await assertPlatformOrg(platformOrgId);
      return send(
        {
          key: { kind: 'platform_customer', projectId, platformOrgId },
          customerOrgId: ctx.customerOrgId,
          senderOrgId: ctx.customerOrgId,
          senderPortalType: 'customer',
          membershipId: ctx.membershipId,
        },
        input,
      );
    }
    throw invalidType('customer', ['vendor', 'platform']);
  };

  const sendAsVendor = async (
    ctx: { vendorOrgId: string; membershipId: string },
    projectId: string,
    input: SendChatMessageInput,
  ): Promise<ChatMessage> => {
    if (input.type === 'customer') {
      // Throws 404 when never shared, 403 (CHAT_ACCESS_REVOKED) when the relationship has since
      // been severed — exactly the write gate wanted, so it's reused rather than re-derived.
      const customerOrgId = await assertVendorWritable(projectId, ctx.vendorOrgId);
      return send(
        {
          key: { kind: 'customer_vendor', projectId, vendorOrgId: ctx.vendorOrgId },
          customerOrgId,
          senderOrgId: ctx.vendorOrgId,
          senderPortalType: 'vendor',
          membershipId: ctx.membershipId,
        },
        input,
      );
    }
    if (input.type === 'platform') {
      if (!input.counterpartyOrgId) throw counterpartyRequired();
      const platformOrgId = input.counterpartyOrgId;
      await assertPlatformOrg(platformOrgId);
      // Same writability rule as the vendor's customer_vendor thread — see the class comment.
      // customerOrgId is NOT stored (see db/schema/chat.ts): the customer is not a party here.
      await assertVendorWritable(projectId, ctx.vendorOrgId);
      return send(
        {
          key: {
            kind: 'platform_vendor',
            projectId,
            vendorOrgId: ctx.vendorOrgId,
            platformOrgId,
          },
          customerOrgId: null,
          senderOrgId: ctx.vendorOrgId,
          senderPortalType: 'vendor',
          membershipId: ctx.membershipId,
        },
        input,
      );
    }
    throw invalidType('vendor', ['customer', 'platform']);
  };

  const sendAsPlatform = async (
    ctx: { targetOrgId: string; platformOrgId: string; membershipId: string },
    projectId: string,
    input: SendChatMessageInput,
  ): Promise<ChatMessage> => {
    // TODO: how a staff member uploads a chat attachment is NOT YET FIGURED OUT — this refusal
    // is a placeholder for an unsolved problem, not a deliberate feature boundary.
    //
    // Two things block it today, and whichever way it's solved has to answer both:
    //   1. `documents.portal_type` is only ever written as an ORG_FACE ('customer' | 'vendor');
    //      no upload path produces a 'platform' row, so nothing could satisfy the ownership
    //      check in `resolveAttachment`.
    //   2. The platform upload route (`uploadForOrg`) files under the org named in the PATH —
    //      the counterparty — not under the acting staff member's own org, so even reusing it
    //      wouldn't produce a file owned by the sender.
    //
    // Refused explicitly rather than silently dropped, so a client gets a clear 400 instead of
    // a confusing "attachment not found" from a lookup that could never match. Reading a
    // counterparty's attachments is unaffected and works normally.
    if (input.attachmentKeys?.length) {
      throw createError(400, 'Attachments are not supported on platform messages', {
        code: 'CHAT_PLATFORM_ATTACHMENT_UNSUPPORTED',
      });
    }

    if (input.type === 'customer') {
      // :orgId already proved to own this project (loadTargetOrg + the route's own check would
      // 404 first for a nonexistent org; this confirms it owns THIS project specifically).
      await assertOwnsProject(ctx.targetOrgId, projectId);
      return send(
        {
          key: { kind: 'platform_customer', projectId, platformOrgId: ctx.platformOrgId },
          customerOrgId: ctx.targetOrgId,
          senderOrgId: ctx.platformOrgId,
          senderPortalType: 'platform',
          membershipId: ctx.membershipId,
        },
        input,
      );
    }
    if (input.type === 'vendor') {
      if (!input.counterpartyOrgId) throw counterpartyRequired();
      const vendorOrgId = input.counterpartyOrgId;
      const customerOrgId = await assertVendorWritable(projectId, vendorOrgId);
      // Defensive cross-check: the vendor's share really does belong to the org staff claim to
      // be acting on behalf of. Cheap, and matches the style every other gate here uses.
      if (customerOrgId !== ctx.targetOrgId) throw createError(404, 'Project not found');
      return send(
        {
          key: {
            kind: 'platform_vendor',
            projectId,
            vendorOrgId,
            platformOrgId: ctx.platformOrgId,
          },
          // NOT stored (see db/schema/chat.ts): the customer is not a party to platform_vendor.
          customerOrgId: null,
          senderOrgId: ctx.platformOrgId,
          senderPortalType: 'platform',
          membershipId: ctx.membershipId,
        },
        input,
      );
    }
    throw invalidType('platform', ['customer', 'vendor']);
  };

  return {
    listThreads,
    getMessages,
    markRead,
    unreadBadge,
    sendAsCustomer,
    sendAsVendor,
    sendAsPlatform,
  };
};

export type ChatService = ReturnType<typeof createChatService>;
