import createError from 'http-errors';
import type { PortalType } from '../../shared/constants/constants.js';
import { presignGetUrl } from '../../shared/s3.js';
import type { IdentityRepository } from '../auth/identity.repository.js';
import type { DocumentsRepository } from '../documents/documents.repository.js';
import type { ProjectsRepository } from '../projects/projects.repository.js';
import type { RfqService } from '../rfq/rfq.service.js';
import { UPLOAD_CONFIGS } from '../uploads/upload.config.js';
import { toChatMessage } from './chat.dto.js';
import type { ChatMessageDetailRow, ChatRepository } from './chat.repository.js';
import type {
  ChatListQuery,
  ChatMessage,
  ChatMessageList,
  SendChatMessageInput,
} from './chat.schema.js';
import type { ChatThreadKey } from './chat.types.js';

/**
 * Project-chat business logic: who may read, who may write, and turning stored rows into the
 * response. A project can host three relations (see db/schema/chat.ts's `thread_kind`):
 * customer↔vendor, platform↔customer, and platform↔vendor. All three share the same read/write
 * split:
 *
 *  - READING is never revoked. Once a conversation exists, both sides keep it. A vendor removed
 *    by the customer still sees what was said — deleting history is not what "remove vendor"
 *    means. The same holds for platform↔vendor once the vendor relationship dies.
 *  - WRITING requires the relation to be live right now — for the two vendor-involving kinds,
 *    the same `org_relationships` row the RFQ gate reads, checked per request rather than cached.
 *    platform↔customer has no such gate: platform's access to its own org's project is
 *    unconditional, since it isn't invited the way a vendor is.
 *  - customer↔vendor has ONE extra write requirement the other two kinds don't: this vendor must
 *    have at least SUBMITTED a quote — `rfq_recipients.status` past `pending` (`submitted` or
 *    `accepted`) — via `!RfqService.isPending`, chat-only, not folded into the shared
 *    `resolveInvitedVendor`/`resolveSharedVendorRead` gate those functions also serve
 *    assembly/fab/po-pi with, where a vendor must be able to act on a still-`pending` share (you
 *    can't require a quote to exist before the vendor has even been allowed to submit one). Read
 *    is unaffected — a `pending`-status thread's history still renders, only sending is blocked
 *    (`CHAT_QUOTE_NOT_SUBMITTED`). platform↔vendor deliberately has NO such requirement: staff
 *    may discuss a vendor's quote with them at any stage.
 *
 * Every read therefore reports `writable` instead of throwing, and every write goes through a
 * gate that does throw. The vendor-involving checks come from `RfqService` so "shared with me"
 * and "still active" are decided in exactly one place (see rfq.service.ts).
 */

/** Chat attachments are uploaded as their own type, so their keys carry its prefix. Derived from
 *  the config rather than written out, so a change to the prefix can't leave this behind. */
const ATTACHMENT_PREFIX = `${UPLOAD_CONFIGS['chat-attachment'].keyPrefix}/`;

export const createChatService = (deps: {
  repo: ChatRepository;
  documents: Pick<DocumentsRepository, 'findByKey'>;
  projects: Pick<ProjectsRepository, 'findByIdWithType'>;
  identity: Pick<IdentityRepository, 'hasPlatformMembership'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor' | 'resolveSharedVendorRead' | 'isPending'>;
}) => {
  const { repo, documents, projects, identity, rfq } = deps;

  /**
   * The customer's own gate. A thread exists only where the project was SHARED with the vendor,
   * so this asks the same question the vendor side does, from the other end: is there a
   * recipient row, and is the relationship still live?
   *
   * Sharing is the check that matters, not project ownership. Gating the customer on ownership
   * alone would let them open a thread with any vendor of theirs, including one this project was
   * never sent to — and that vendor could never read it, because their own gate demands the
   * recipient row. Messages into a thread the other side cannot open is the one outcome worth
   * designing out.
   *
   * Ownership still has to hold, and comes free: the recipient row names the project's owner, so
   * a project belonging to someone else fails the comparison and 404s exactly like one that
   * doesn't exist.
   *
   * WRITING additionally requires THIS vendor to have at least submitted a quote —
   * `relationshipActive && quoteSubmitted`. History stays readable through either failure (both
   * fold into `writable`); only the write path (`sendAsCustomer`/`sendAsVendor`) needs to tell
   * the two apart, which is why both flags are returned rather than just the one boolean.
   */
  const gateCustomer = async (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
  ): Promise<{
    writable: boolean;
    relationshipActive: boolean;
    quoteSubmitted: boolean;
  }> => {
    const shared = await rfq.resolveSharedVendorRead(projectId, vendorOrgId);
    if (shared.customerOrgId !== customerOrgId)
      throw createError(404, 'Project not found');
    const quoteSubmitted = !(await rfq.isPending(projectId, vendorOrgId));
    return {
      writable: shared.writable && quoteSubmitted,
      relationshipActive: shared.writable,
      quoteSubmitted,
    };
  };

  /**
   * The customer's gate for their thread with the PLATFORM — the mirror of what
   * `resolvePlatformContext` does from the staff side, arriving at the same `platform_customer`
   * row from the other end.
   *
   * Two checks, and the second is the one that has no equivalent on the vendor path. Staff get
   * their own org for free from `loadPlatformMembership`; a customer types an org id into a path
   * param, so nothing but this proves the org they named actually holds platform access. Without
   * it, a customer could open a `platform_customer`-kind thread against any org they can guess,
   * recording an ordinary company as "the platform" side of the conversation.
   *
   * Both failures answer the SAME 404 as a project that doesn't exist: whether the project isn't
   * theirs, or the org they named isn't platform, is not something the response should let them
   * distinguish — otherwise this becomes a probe for which org ids hold platform access.
   *
   * `writable` is always true. Unlike the vendor kinds there is no relationship to sever here:
   * platform was never invited, so nothing can un-invite it (see the platform side's
   * `resolvePlatformContext`, which returns the same).
   */
  const gateCustomerToPlatform = async (
    customerOrgId: string,
    projectId: string,
    platformOrgId: string,
  ): Promise<{ writable: true }> => {
    if (!(await projects.findByIdWithType(customerOrgId, projectId))) {
      throw createError(404, 'Project not found');
    }
    if (!(await identity.hasPlatformMembership(platformOrgId))) {
      throw createError(404, 'Project not found');
    }
    return { writable: true };
  };

  /**
   * The vendor's gate for their thread with the PLATFORM — the mirror of `gateCustomerToPlatform`,
   * and the other end of the `platform_vendor` row staff reach via `resolvePlatformContext`.
   *
   * Differs from the customer's version in what proves access: a vendor doesn't own the project,
   * so ownership can't be the test. The RFQ share is — and it conveniently also yields the
   * `customerOrgId` the thread row needs as its tenant-safety FK anchor, which is why this returns
   * it rather than just a writability flag.
   *
   * The platform-org check and its indistinguishable 404 are identical to the customer side, for
   * the same reason: this must not become a probe for which orgs hold platform access.
   *
   * Unlike `platform_customer`, `writable` here is NOT always true. Two things can withhold it,
   * and both are shared verbatim with the staff end (`resolvePlatformContext`) so the two never
   * disagree about who may speak: the vendor's own relationship with the customer, and whether
   * that vendor has moved off `pending` (see `!rfq.isPending`). Remove the vendor, or catch them
   * before they've quoted, and BOTH ends of the staff↔vendor thread go read-only together —
   * never one side able to write into a thread the other cannot answer.
   */
  const gateVendorToPlatform = async (
    vendorOrgId: string,
    projectId: string,
    platformOrgId: string,
  ): Promise<{
    customerOrgId: string;
    writable: boolean;
    relationshipActive: boolean;
    quoteSubmitted: boolean;
  }> => {
    const shared = await rfq.resolveSharedVendorRead(projectId, vendorOrgId);
    if (!(await identity.hasPlatformMembership(platformOrgId))) {
      throw createError(404, 'Project not found');
    }
    const quoteSubmitted = !(await rfq.isPending(projectId, vendorOrgId));
    return {
      customerOrgId: shared.customerOrgId,
      writable: shared.writable && quoteSubmitted,
      relationshipActive: shared.writable,
      quoteSubmitted,
    };
  };

  /**
   * Platform's own gate. `targetOrgId` is whichever org is named in the platform route's path —
   * it could be the project's owner OR one of its invited vendors, and this is what tells the two
   * apart: try ownership first (cheap, and the common case — most platform chat is with the
   * customer), and only fall back to the RFQ share if it isn't the owner. A `targetOrgId` that is
   * neither 404s exactly like a project that doesn't exist.
   *
   * `platform_customer` is unconditionally writable — platform wasn't invited the way a vendor
   * was, so there's no relationship to sever. `platform_vendor` inherits the vendor's own
   * writability on BOTH counts, matching `gateVendorToPlatform` exactly: if the customer has
   * removed that vendor, or that vendor is still `pending` with nothing quoted, staff lose the
   * ability to write about it just as the vendor does. Keeping the two identical is the point —
   * a thread only one side can write into is the outcome worth designing out.
   */
  const resolvePlatformContext = async (
    targetOrgId: string,
    projectId: string,
  ): Promise<
    | {
        kind: 'platform_customer';
        customerOrgId: string;
        vendorOrgId: null;
        writable: true;
      }
    | {
        kind: 'platform_vendor';
        customerOrgId: string;
        vendorOrgId: string;
        writable: boolean;
        relationshipActive: boolean;
        quoteSubmitted: boolean;
      }
  > => {
    const ownProject = await projects.findByIdWithType(targetOrgId, projectId);
    if (ownProject) {
      return {
        kind: 'platform_customer',
        customerOrgId: targetOrgId,
        vendorOrgId: null,
        writable: true,
      };
    }
    // Throws 404 if targetOrgId is neither the owner nor ever shared this project at all.
    const shared = await rfq.resolveSharedVendorRead(projectId, targetOrgId);
    const quoteSubmitted = !(await rfq.isPending(projectId, targetOrgId));
    return {
      kind: 'platform_vendor',
      customerOrgId: shared.customerOrgId,
      vendorOrgId: targetOrgId,
      writable: shared.writable && quoteSubmitted,
      relationshipActive: shared.writable,
      quoteSubmitted,
    };
  };

  /**
   * Resolve an `attachmentKey` the sender claims, to the `documents` row it names.
   *
   * Two checks, both load-bearing. The key must sit under the chat-attachment prefix, so a
   * sender cannot quote one of their OTHER files — a KYC paper, a BOM — and have chat hand it
   * to the counterparty; only files uploaded for a conversation may travel through one. And the
   * lookup is scoped to the sender's own (org, face), which is what proves the file is theirs:
   * another org's key, or their other face's, reads as absent and 404s identically, so nothing
   * is revealed either way.
   *
   * This check is the ONLY thing standing between a message and someone else's document — the
   * FK on `chat_messages.attachment_document_id` is a plain reference to `documents.id` and
   * cannot enforce ownership, because pairing it with `sender_org_id` would force ON DELETE SET
   * NULL to null a NOT NULL column. Do not remove it.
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

  /** Mint a short-lived download URL for a message's attachment, if it still has one. Signing is
   *  per message, so a page of history costs one presign per attached file. */
  const withAttachmentUrl = async (row: ChatMessageDetailRow): Promise<ChatMessage> =>
    toChatMessage(row, row.attachmentKey ? await presignGetUrl(row.attachmentKey) : null);

  /**
   * A page of one thread's history. `writable` is passed in by the caller's side, which has
   * already resolved it; a thread nobody has written to yet has no row at all, and answers as
   * an empty page rather than a 404 — the chat box must render before either side speaks.
   */
  const renderHistory = async (
    key: ChatThreadKey,
    writable: boolean,
    query: ChatListQuery,
  ): Promise<ChatMessageList> => {
    const pagination = { total: 0, limit: query.limit, offset: query.offset };
    const thread = await repo.findThread(key);
    if (!thread) return { items: [], writable, pagination };

    const { rows, total } = await repo.listMessages(thread.id, query);
    return {
      items: await Promise.all(rows.map(withAttachmentUrl)),
      writable,
      pagination: { ...pagination, total },
    };
  };

  /** Shared tail of every send path: resolve any attachment, then append. Split out because the
   *  three relations differ only in how they proved access and which key/org is speaking. */
  const send = async (
    ctx: {
      key: ChatThreadKey;
      customerOrgId: string;
      senderOrgId: string;
      senderPortalType: PortalType;
      membershipId: string;
    },
    input: SendChatMessageInput,
  ): Promise<ChatMessage> => {
    const attachmentDocumentId = input.attachmentKey
      ? await resolveAttachment(
          ctx.senderOrgId,
          ctx.senderPortalType,
          input.attachmentKey,
        )
      : null;

    const row = await repo.appendMessage({
      key: ctx.key,
      customerOrgId: ctx.customerOrgId,
      senderMembershipId: ctx.membershipId,
      senderOrgId: ctx.senderOrgId,
      body: input.body ?? null,
      attachmentDocumentId,
    });
    return withAttachmentUrl(row);
  };

  // --- Customer side ----------------------------------------------------------
  // The caller owns the project, but that alone is not entitlement: the vendor must have been
  // sent it. `gateCustomer` proves both, and reports whether the link is still live.

  const listForCustomer = async (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
    query: ChatListQuery,
  ): Promise<ChatMessageList> => {
    const { writable } = await gateCustomer(customerOrgId, projectId, vendorOrgId);
    return renderHistory(
      { kind: 'customer_vendor', projectId, vendorOrgId },
      writable,
      query,
    );
  };

  const sendAsCustomer = async (
    ctx: { customerOrgId: string; membershipId: string },
    projectId: string,
    vendorOrgId: string,
    input: SendChatMessageInput,
  ): Promise<ChatMessage> => {
    const { relationshipActive, quoteSubmitted } = await gateCustomer(
      ctx.customerOrgId,
      projectId,
      vendorOrgId,
    );
    if (!relationshipActive) {
      throw createError(403, 'This vendor relationship is no longer active', {
        code: 'CHAT_ACCESS_REVOKED',
      });
    }
    if (!quoteSubmitted) {
      throw createError(403, "This vendor hasn't submitted a quote yet", {
        code: 'CHAT_QUOTE_NOT_SUBMITTED',
      });
    }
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
  };

  // --- Customer -> platform ------------------------------------------------------
  // The same `platform_customer` thread staff reach from their own tree, addressed from the
  // customer's side. They name the platform org by id (they have no membership to infer it from,
  // the way staff do), which is why `gateCustomerToPlatform` has to verify that org really is one.

  const listCustomerWithPlatform = async (
    customerOrgId: string,
    projectId: string,
    platformOrgId: string,
    query: ChatListQuery,
  ): Promise<ChatMessageList> => {
    const { writable } = await gateCustomerToPlatform(
      customerOrgId,
      projectId,
      platformOrgId,
    );
    return renderHistory(
      { kind: 'platform_customer', projectId, platformOrgId },
      writable,
      query,
    );
  };

  const sendCustomerToPlatform = async (
    ctx: { customerOrgId: string; membershipId: string },
    projectId: string,
    platformOrgId: string,
    input: SendChatMessageInput,
  ): Promise<ChatMessage> => {
    // No writability branch: this kind is never revoked, so the gate either throws or allows.
    await gateCustomerToPlatform(ctx.customerOrgId, projectId, platformOrgId);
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
  };

  // --- Vendor -> platform ---------------------------------------------------------
  // The `platform_vendor` thread staff reach from their own tree, addressed from the vendor's end.
  // Unlike the customer's platform thread, this one CAN go read-only: it rides on the vendor's
  // relationship with the customer, so severing that stops both ends writing.

  const listVendorWithPlatform = async (
    vendorOrgId: string,
    projectId: string,
    platformOrgId: string,
    query: ChatListQuery,
  ): Promise<ChatMessageList> => {
    const { writable } = await gateVendorToPlatform(
      vendorOrgId,
      projectId,
      platformOrgId,
    );
    return renderHistory(
      { kind: 'platform_vendor', projectId, vendorOrgId, platformOrgId },
      writable,
      query,
    );
  };

  const sendVendorToPlatform = async (
    ctx: { vendorOrgId: string; membershipId: string },
    projectId: string,
    platformOrgId: string,
    input: SendChatMessageInput,
  ): Promise<ChatMessage> => {
    const { customerOrgId, relationshipActive, quoteSubmitted } =
      await gateVendorToPlatform(ctx.vendorOrgId, projectId, platformOrgId);
    if (!relationshipActive) {
      throw createError(403, 'This vendor relationship is no longer active', {
        code: 'CHAT_ACCESS_REVOKED',
      });
    }
    if (!quoteSubmitted) {
      throw createError(403, "You haven't submitted a quote yet", {
        code: 'CHAT_QUOTE_NOT_SUBMITTED',
      });
    }
    return send(
      {
        key: {
          kind: 'platform_vendor',
          projectId,
          vendorOrgId: ctx.vendorOrgId,
          platformOrgId,
        },
        // The project's owner, from the RFQ share — the thread's FK anchor, not a participant.
        customerOrgId,
        senderOrgId: ctx.vendorOrgId,
        senderPortalType: 'vendor',
        membershipId: ctx.membershipId,
      },
      input,
    );
  };

  // --- Vendor side ------------------------------------------------------------
  // Here the project belongs to someone else, so access comes from the RFQ share: 404 if it was
  // never shared with this vendor, and — on writes only — 403 once the relationship is dead.

  const listForVendor = async (
    vendorOrgId: string,
    projectId: string,
    query: ChatListQuery,
  ): Promise<ChatMessageList> => {
    const shared = await rfq.resolveSharedVendorRead(projectId, vendorOrgId);
    const quoteSubmitted = !(await rfq.isPending(projectId, vendorOrgId));
    return renderHistory(
      { kind: 'customer_vendor', projectId, vendorOrgId },
      shared.writable && quoteSubmitted,
      query,
    );
  };

  const sendAsVendor = async (
    ctx: { vendorOrgId: string; membershipId: string },
    projectId: string,
    input: SendChatMessageInput,
  ): Promise<ChatMessage> => {
    // Throws 404 when never shared, 403 (RFQ_ACCESS_REVOKED) when the relationship is gone —
    // exactly the write gate wanted, so it's reused rather than re-derived.
    const customerOrgId = await rfq.resolveInvitedVendor(projectId, ctx.vendorOrgId);
    if (await rfq.isPending(projectId, ctx.vendorOrgId)) {
      throw createError(403, "This vendor hasn't submitted a quote yet", {
        code: 'CHAT_QUOTE_NOT_SUBMITTED',
      });
    }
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
  };

  // --- Platform side ------------------------------------------------------------
  // `targetOrgId` is whichever org the platform route names — the project's owner or one of its
  // invited vendors — and `resolvePlatformContext` is what tells the two apart, dispatching to
  // the right thread_kind. No `requireRole`, matching the other two trees: any staff member with
  // platform access may read and write.

  const listForPlatform = async (
    targetOrgId: string,
    projectId: string,
    platformOrgId: string,
    query: ChatListQuery,
  ): Promise<ChatMessageList> => {
    const ctx = await resolvePlatformContext(targetOrgId, projectId);
    const key: ChatThreadKey =
      ctx.kind === 'platform_customer'
        ? { kind: 'platform_customer', projectId, platformOrgId }
        : {
            kind: 'platform_vendor',
            projectId,
            vendorOrgId: ctx.vendorOrgId,
            platformOrgId,
          };
    return renderHistory(key, ctx.writable, query);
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
    if (input.attachmentKey) {
      throw createError(400, 'Attachments are not supported on platform messages', {
        code: 'CHAT_PLATFORM_ATTACHMENT_UNSUPPORTED',
      });
    }

    const resolved = await resolvePlatformContext(ctx.targetOrgId, projectId);
    // Only the vendor kind can be unwritable; platform_customer is always true, and TS narrows
    // on that so the two reasons below are only reachable for platform_vendor.
    if (resolved.kind === 'platform_vendor' && !resolved.relationshipActive) {
      throw createError(403, 'This vendor relationship is no longer active', {
        code: 'CHAT_ACCESS_REVOKED',
      });
    }
    if (resolved.kind === 'platform_vendor' && !resolved.quoteSubmitted) {
      throw createError(403, "This vendor hasn't submitted a quote yet", {
        code: 'CHAT_QUOTE_NOT_SUBMITTED',
      });
    }
    const key: ChatThreadKey =
      resolved.kind === 'platform_customer'
        ? { kind: 'platform_customer', projectId, platformOrgId: ctx.platformOrgId }
        : {
            kind: 'platform_vendor',
            projectId,
            vendorOrgId: resolved.vendorOrgId,
            platformOrgId: ctx.platformOrgId,
          };
    return send(
      {
        key,
        customerOrgId: resolved.customerOrgId,
        senderOrgId: ctx.platformOrgId,
        senderPortalType: 'platform',
        membershipId: ctx.membershipId,
      },
      input,
    );
  };

  return {
    listForCustomer,
    sendAsCustomer,
    listCustomerWithPlatform,
    sendCustomerToPlatform,
    listForVendor,
    sendAsVendor,
    listVendorWithPlatform,
    sendVendorToPlatform,
    listForPlatform,
    sendAsPlatform,
  };
};

export type ChatService = ReturnType<typeof createChatService>;
