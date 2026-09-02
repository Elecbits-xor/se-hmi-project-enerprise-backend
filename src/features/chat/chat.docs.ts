import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  chatListQuerySchema,
  chatMessageListSchema,
  chatMessageSchema,
  sendChatMessageSchema,
} from './chat.schema.js';

const customerParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
  vendorOrgId: z.string().uuid(),
});
const vendorParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});
// The customer's end of its thread with the platform: its own org in `orgId`, and the platform's
// named explicitly in `platformOrgId` (a customer has no platform membership to infer it from).
const customerPlatformParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
  platformOrgId: z.string().uuid(),
});
// The vendor's end of its thread with the platform — its own org in `orgId`, the platform named
// explicitly, same reason as the customer's above.
const vendorPlatformParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
  platformOrgId: z.string().uuid(),
});
// Same shape, but on the platform tree `orgId` is whichever counterparty staff are talking to —
// the project's owner or one of its invited vendors — named separately so the descriptions can
// say so.
const platformParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

/** How an attachment gets onto a message — the same note on both send endpoints, since the
 *  two-step flow is the one non-obvious part of the contract. */
const ATTACHMENT_NOTE =
  'To attach a file, upload it FIRST via POST /{portal}/orgs/{orgId}/uploads/chat-attachment ' +
  '(multipart, field "files") and pass the returned `key` as `attachmentKey`. The file must be ' +
  "a chat attachment uploaded by the sender's own organization; anything else is rejected. A " +
  'message needs text, an attachment, or both.';

/** OpenAPI registration for project chat (customer + vendor + platform). */
export const registerChatDocs = (registry: OpenAPIRegistry): void => {
  // --- Customer ---
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/projects/{projectId}/chat/{vendorOrgId}',
    tags: ['Chat'],
    summary: "A page of the project chat with one vendor (customer's view)",
    description:
      'Oldest message first by default. A thread nobody has written to yet is not an error — ' +
      'it answers with an empty list, so the chat box renders before either side speaks. ' +
      '`writable` is false once the vendor relationship has been removed: the history stays ' +
      'readable, but sending will be refused.',
    security: [{ bearerAuth: [] }],
    request: { params: customerParams, query: chatListQuerySchema },
    responses: {
      200: jsonResponse('A page of chat messages', chatMessageListSchema),
      400: errorResponse('Invalid id or query parameter'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/projects/{projectId}/chat/{vendorOrgId}',
    tags: ['Chat'],
    summary: 'Send a message to a vendor about a project (any member)',
    description: ATTACHMENT_NOTE,
    security: [{ bearerAuth: [] }],
    request: { params: customerParams, body: jsonBody(sendChatMessageSchema) },
    responses: {
      201: jsonResponse('The created message', chatMessageSchema),
      400: errorResponse(
        'Empty message, invalid id, or the file is not a chat attachment',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('The vendor relationship is no longer active'),
      404: errorResponse('Project or attachment not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // --- Customer -> platform ---
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/projects/{projectId}/chat/platform/{platformOrgId}',
    tags: ['Chat'],
    summary: "A page of the project chat with the platform (customer's view)",
    description:
      'The same thread platform staff see from their own portal, read from the customer end. ' +
      '`writable` is always true for this thread: unlike a vendor, the platform was never ' +
      'invited, so there is no relationship that severing could revoke.',
    security: [{ bearerAuth: [] }],
    request: { params: customerPlatformParams, query: chatListQuerySchema },
    responses: {
      200: jsonResponse('A page of chat messages', chatMessageListSchema),
      400: errorResponse('Invalid id or query parameter'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse(
        'Project not found, or the named organization does not hold platform access — the ' +
          'two are deliberately indistinguishable',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/projects/{projectId}/chat/platform/{platformOrgId}',
    tags: ['Chat'],
    summary: 'Send a message to the platform about a project (any member)',
    description: ATTACHMENT_NOTE,
    security: [{ bearerAuth: [] }],
    request: { params: customerPlatformParams, body: jsonBody(sendChatMessageSchema) },
    responses: {
      201: jsonResponse('The created message', chatMessageSchema),
      400: errorResponse(
        'Empty message, invalid id, or the file is not a chat attachment',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse(
        'Project, attachment, or platform organization not found — the last two are ' +
          'deliberately indistinguishable from a missing project',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  // --- Vendor ---
  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/projects/{projectId}/chat',
    tags: ['Chat'],
    summary: "A page of the project chat with the customer (vendor's view)",
    description:
      "The thread for the project this vendor was shared. Same shape as the customer's view; " +
      'no vendor id in the path because the caller IS the vendor side. A project never shared ' +
      'with this organization answers 404, the same as one that does not exist.',
    security: [{ bearerAuth: [] }],
    request: { params: vendorParams, query: chatListQuerySchema },
    responses: {
      200: jsonResponse('A page of chat messages', chatMessageListSchema),
      400: errorResponse('Invalid id or query parameter'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Project not found or not shared with this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/projects/{projectId}/chat',
    tags: ['Chat'],
    summary: 'Send a message to the customer about a shared project (any member)',
    description: ATTACHMENT_NOTE,
    security: [{ bearerAuth: [] }],
    request: { params: vendorParams, body: jsonBody(sendChatMessageSchema) },
    responses: {
      201: jsonResponse('The created message', chatMessageSchema),
      400: errorResponse(
        'Empty message, invalid id, or the file is not a chat attachment',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('This project is no longer shared with your organization'),
      404: errorResponse('Project not found, not shared, or attachment not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // --- Vendor -> platform ---
  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/projects/{projectId}/chat/platform/{platformOrgId}',
    tags: ['Chat'],
    summary: "A page of the project chat with the platform (vendor's view)",
    description:
      'The same thread platform staff see from their own portal, read from the vendor end. ' +
      "Unlike the customer's platform thread, `writable` CAN be false here: this conversation " +
      "rides on the vendor's relationship with the customer, so if that is removed both ends " +
      'go read-only while the history stays visible.',
    security: [{ bearerAuth: [] }],
    request: { params: vendorPlatformParams, query: chatListQuerySchema },
    responses: {
      200: jsonResponse('A page of chat messages', chatMessageListSchema),
      400: errorResponse('Invalid id or query parameter'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse(
        'Project not shared with this organization, or the named organization does not hold ' +
          'platform access — the two are deliberately indistinguishable',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/projects/{projectId}/chat/platform/{platformOrgId}',
    tags: ['Chat'],
    summary: 'Send a message to the platform about a shared project (any member)',
    description: ATTACHMENT_NOTE,
    security: [{ bearerAuth: [] }],
    request: { params: vendorPlatformParams, body: jsonBody(sendChatMessageSchema) },
    responses: {
      201: jsonResponse('The created message', chatMessageSchema),
      400: errorResponse(
        'Empty message, invalid id, or the file is not a chat attachment',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('The vendor relationship is no longer active'),
      404: errorResponse(
        'Project not shared, attachment not found, or the named organization does not hold ' +
          'platform access',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  // --- Platform (XOR staff) ---
  registry.registerPath({
    method: 'get',
    path: '/platform/organizations/{orgId}/projects/{projectId}/chat',
    tags: ['Chat'],
    summary: "A page of a project's chat with the org named in the path (staff view)",
    description:
      "The org can be the project's OWNER or one of its invited vendors — both are reached " +
      "through this same path, and the response is that org's own thread with the platform, " +
      'whichever kind it is. A `:orgId` that is neither the owner nor an invited vendor answers ' +
      '404, the same as a project that does not exist.',
    security: [{ bearerAuth: [] }],
    request: { params: platformParams, query: chatListQuerySchema },
    responses: {
      200: jsonResponse('A page of chat messages', chatMessageListSchema),
      400: errorResponse('Invalid id or query parameter'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('No platform access'),
      404: errorResponse('Project not found, or not shared with this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/platform/organizations/{orgId}/projects/{projectId}/chat',
    tags: ['Chat'],
    summary: 'Send a message to the org named in the path about their project (staff)',
    description:
      "The acting staff member's own organization is recorded as the sender. Text only — " +
      '`attachmentKey` is rejected, because a document cannot be stored under the platform ' +
      "face; staff can still read attachments the other side sent. Writing to the project's " +
      "owner is always allowed; writing to a vendor follows that vendor's own relationship " +
      'with the customer, same as the vendor chat — sever it and this 403s too.',
    security: [{ bearerAuth: [] }],
    request: { params: platformParams, body: jsonBody(sendChatMessageSchema) },
    responses: {
      201: jsonResponse('The created message', chatMessageSchema),
      400: errorResponse('Empty message, invalid id, or an attachment was supplied'),
      401: errorResponse('Not authenticated'),
      403: errorResponse(
        'No platform access, or the vendor relationship is no longer active',
      ),
      404: errorResponse('Project not found, or not shared with this organization'),
      default: errorResponse('Unexpected error'),
    },
  });
};
