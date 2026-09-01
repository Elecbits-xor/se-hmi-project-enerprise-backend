import createError from 'http-errors';
import type { PortalType } from '../../shared/constants/constants.js';
import { presignGetUrl } from '../../shared/s3.js';
import type { DocumentsRepository } from '../documents/documents.repository.js';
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

/**
 * Project-chat business logic: who may read, who may write, and turning stored rows into the
 * response.
 *
 * The access model has two halves that must not be collapsed into one check:
 *
 *  - READING is never revoked. Once a conversation exists, both sides keep it. A vendor removed
 *    by the customer still sees what was said — deleting history is not what "remove vendor"
 *    means.
 *  - WRITING requires the customer<->vendor relationship to be live right now. The same
 *    `org_relationships` row the RFQ gate reads, checked per request rather than cached.
 *
 * Every read therefore reports `writable` instead of throwing, and every write goes through a
 * gate that does throw. Both come from `RfqService` so "shared with me" and "still active" are
 * decided in exactly one place (see rfq.service.ts).
 */

/** Chat attachments are uploaded as their own type, so their keys carry its prefix. Derived from
 *  the config rather than written out, so a change to the prefix can't leave this behind. */
const ATTACHMENT_PREFIX = `${UPLOAD_CONFIGS['chat-attachment'].keyPrefix}/`;

export const createChatService = (deps: {
  repo: ChatRepository;
  documents: Pick<DocumentsRepository, 'findByKey'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor' | 'resolveSharedVendorRead'>;
}) => {
  const { repo, documents, rfq } = deps;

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
   */
  const gateCustomer = async (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
  ): Promise<{ writable: boolean }> => {
    const shared = await rfq.resolveSharedVendorRead(projectId, vendorOrgId);
    if (shared.customerOrgId !== customerOrgId)
      throw createError(404, 'Project not found');
    return { writable: shared.writable };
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
    projectId: string,
    vendorOrgId: string,
    writable: boolean,
    query: ChatListQuery,
  ): Promise<ChatMessageList> => {
    const pagination = { total: 0, limit: query.limit, offset: query.offset };
    const thread = await repo.findThread(projectId, vendorOrgId);
    if (!thread) return { items: [], writable, pagination };

    const { rows, total } = await repo.listMessages(thread.id, query);
    return {
      items: await Promise.all(rows.map(withAttachmentUrl)),
      writable,
      pagination: { ...pagination, total },
    };
  };

  /** Shared tail of both send paths: resolve any attachment, then append. Split out because the
   *  two sides differ only in how they proved access and which org is speaking. */
  const send = async (
    ctx: {
      projectId: string;
      customerOrgId: string;
      vendorOrgId: string;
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
      projectId: ctx.projectId,
      customerOrgId: ctx.customerOrgId,
      vendorOrgId: ctx.vendorOrgId,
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
    return renderHistory(projectId, vendorOrgId, writable, query);
  };

  const sendAsCustomer = async (
    ctx: { customerOrgId: string; membershipId: string },
    projectId: string,
    vendorOrgId: string,
    input: SendChatMessageInput,
  ): Promise<ChatMessage> => {
    const { writable } = await gateCustomer(ctx.customerOrgId, projectId, vendorOrgId);
    if (!writable) {
      throw createError(403, 'This vendor relationship is no longer active', {
        code: 'CHAT_ACCESS_REVOKED',
      });
    }
    return send(
      {
        projectId,
        customerOrgId: ctx.customerOrgId,
        vendorOrgId,
        senderOrgId: ctx.customerOrgId,
        senderPortalType: 'customer',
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
    const { writable } = await rfq.resolveSharedVendorRead(projectId, vendorOrgId);
    return renderHistory(projectId, vendorOrgId, writable, query);
  };

  const sendAsVendor = async (
    ctx: { vendorOrgId: string; membershipId: string },
    projectId: string,
    input: SendChatMessageInput,
  ): Promise<ChatMessage> => {
    // Throws 404 when never shared, 403 (RFQ_ACCESS_REVOKED) when the relationship is gone —
    // exactly the write gate wanted, so it's reused rather than re-derived.
    const customerOrgId = await rfq.resolveInvitedVendor(projectId, ctx.vendorOrgId);
    return send(
      {
        projectId,
        customerOrgId,
        vendorOrgId: ctx.vendorOrgId,
        senderOrgId: ctx.vendorOrgId,
        senderPortalType: 'vendor',
        membershipId: ctx.membershipId,
      },
      input,
    );
  };

  return { listForCustomer, sendAsCustomer, listForVendor, sendAsVendor };
};

export type ChatService = ReturnType<typeof createChatService>;
