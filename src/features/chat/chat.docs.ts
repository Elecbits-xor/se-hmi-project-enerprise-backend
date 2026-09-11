import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  chatListQuerySchema,
  chatMessageListSchema,
  chatMessageSchema,
  chatThreadListSchema,
  chatUnreadBadgeSchema,
  sendChatMessageSchema,
  sendCustomerChatMessageSchema,
} from './chat.schema.js';

const orgProjectParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});
const threadParams = orgProjectParams.extend({ threadId: z.string().uuid() });

const SEND_NOTE =
  'To attach files, upload them FIRST via POST /{portal}/orgs/{orgId}/uploads/chat-attachment ' +
  '(multipart, field "files") and pass the returned `key`s as `attachmentKeys` (see that ' +
  "field's own limit on how many). Every key must be a chat attachment uploaded by the " +
  "sender's own organization; anything else is rejected. A message needs text, at least one " +
  'attachment, or both. `type` names which relation this message belongs to; ' +
  '`counterpartyOrgId` is required whenever more than one candidate exists (e.g. a project can ' +
  'have several invited vendors) and ignored/unneeded otherwise.\n\n' +
  'An attachment sent on a customer<->vendor thread is ALSO placed on the project, so the ' +
  "recipient finds it in that project's file room (GET /documents?projectId=...) and not only " +
  'in the conversation. It is shared with the two parties to this thread and nobody else: on a ' +
  'project quoted by several vendors, one vendor never sees what another sent. Platform ' +
  'messages carry no attachments at all, so nothing is placed for them. The file stays in the ' +
  "sender's library either way, and the sender may revoke the share at any time — doing so " +
  'removes it from the file room, not from the conversation it was sent in.';

const THREAD_LIST_NOTE =
  'Every conversation this caller is party to on the project, each with its own `writable` and ' +
  '`unreadCount` — a project can host several threads at once (e.g. one per invited vendor).';

/** Registers one portal's five project-scoped routes: threads, messages, read, send, and the
 *  unread badge. All five are structurally identical across portals; only the descriptions, the
 *  path prefix, and which `send*` handler backs the POST differ — pulled into one function
 *  rather than triplicated by hand, since a change to one portal's wording is meant to apply to
 *  all three (see chat.controller.ts's own note that the handlers ARE the same across portals). */
const registerPortalChatDocs = (
  registry: OpenAPIRegistry,
  opts: {
    portal: 'customer' | 'vendor' | 'platform';
    basePath: string; // e.g. '/customer/orgs/{orgId}' or '/platform/organizations/{orgId}'
    sendTypeNote: string;
    authNote: string;
    // The send body schema for this portal — customer has its own (narrower `type`, required
    // counterpartyOrgId); vendor/platform share the base schema.
    sendBody: Parameters<typeof jsonBody>[0];
  },
): void => {
  const { portal, basePath, sendTypeNote, authNote, sendBody } = opts;

  registry.registerPath({
    method: 'get',
    path: `${basePath}/projects/{projectId}/chat/threads`,
    tags: ['Chat'],
    summary: `Every conversation on a project (${portal}'s view)`,
    description: `${THREAD_LIST_NOTE} ${authNote}`,
    security: [{ bearerAuth: [] }],
    request: { params: orgProjectParams },
    responses: {
      200: jsonResponse('This caller’s threads on the project', chatThreadListSchema),
      400: errorResponse('Invalid id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Project not found (or not shared with this organization)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${basePath}/projects/{projectId}/chat/threads/{threadId}/messages`,
    tags: ['Chat'],
    summary: 'One conversation’s history',
    description:
      'Oldest message first by default. `writable` reflects whether the underlying relation is ' +
      'currently live — history is unaffected either way.',
    security: [{ bearerAuth: [] }],
    request: { params: threadParams, query: chatListQuerySchema },
    responses: {
      200: jsonResponse('A page of chat messages', chatMessageListSchema),
      400: errorResponse('Invalid id or query parameter'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Thread not found (including one belonging to a different org)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${basePath}/projects/{projectId}/chat/threads/{threadId}/read`,
    tags: ['Chat'],
    summary: 'Advance MY read cursor on a conversation',
    description:
      'Marks everything in the thread read as of now, for the calling person only — read state ' +
      'is per membership, not per org, since two people on the same team can be at different ' +
      'points in the same conversation. Always allowed regardless of `writable`.',
    security: [{ bearerAuth: [] }],
    request: { params: threadParams },
    responses: {
      204: { description: 'Marked read' },
      400: errorResponse('Invalid id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Thread not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${basePath}/projects/{projectId}/chat/messages`,
    tags: ['Chat'],
    summary: `Send a message (${portal})`,
    description: `${SEND_NOTE} ${sendTypeNote}`,
    security: [{ bearerAuth: [] }],
    request: { params: orgProjectParams, body: jsonBody(sendBody) },
    responses: {
      201: jsonResponse('The created message', chatMessageSchema),
      400: errorResponse(
        'Empty message, invalid id/type, or a missing counterpartyOrgId',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not writable: the org relationship is no longer active'),
      404: errorResponse('Project, counterparty, or attachment not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${basePath}/projects/{projectId}/chat/unread-count`,
    tags: ['Chat'],
    summary: `Unread chat badge for a project (${portal})`,
    description:
      '`unreadCount` counts CONVERSATIONS with something unread, not messages — five unread ' +
      'messages in one thread still reads `1`. Only threads with at least one unread message ' +
      'appear in `threads`. Scoped to this project — one badge per project a client has open.',
    security: [{ bearerAuth: [] }],
    request: { params: orgProjectParams },
    responses: {
      200: jsonResponse(
        'Threads with something unread on this project',
        chatUnreadBadgeSchema,
      ),
      400: errorResponse('Invalid id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Project not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};

/** OpenAPI registration for project chat — 15 paths: 5 project-scoped routes (threads, messages,
 *  read, send, unread-count) for each of the customer, vendor, and platform portals. */
export const registerChatDocs = (registry: OpenAPIRegistry): void => {
  registerPortalChatDocs(registry, {
    portal: 'customer',
    basePath: '/customer/orgs/{orgId}',
    sendTypeNote:
      "`type` is 'vendor' (counterpartyOrgId required) or 'platform' (counterpartyOrgId " +
      'required, validated as a real platform org).',
    authNote: 'Requires the caller to own the project.',
    sendBody: sendCustomerChatMessageSchema,
  });

  registerPortalChatDocs(registry, {
    portal: 'vendor',
    basePath: '/vendor/orgs/{orgId}',
    sendTypeNote:
      "`type` is 'customer' (no counterpartyOrgId needed — a project has exactly one owner) or " +
      "'platform' (counterpartyOrgId required).",
    authNote: 'Requires the project to have been RFQ-shared with this vendor.',
    sendBody: sendChatMessageSchema,
  });

  registerPortalChatDocs(registry, {
    portal: 'platform',
    basePath: '/platform/organizations/{orgId}',
    sendTypeNote:
      "`type` is 'customer' (no counterpartyOrgId — it's `:orgId`, already proven to own the " +
      "project) or 'vendor' (counterpartyOrgId required). Attachments are always rejected on " +
      'this tree (400 CHAT_PLATFORM_ATTACHMENT_UNSUPPORTED) — see the TODO in chat.service.ts.',
    authNote:
      "`:orgId` is the project's owner, proven by loadTargetOrg, not a counterparty.",
    sendBody: sendChatMessageSchema,
  });
};
