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

/** How an attachment gets onto a message — the same note on both send endpoints, since the
 *  two-step flow is the one non-obvious part of the contract. */
const ATTACHMENT_NOTE =
  'To attach a file, upload it FIRST via POST /{portal}/orgs/{orgId}/uploads/chat-attachment ' +
  '(multipart, field "files") and pass the returned `key` as `attachmentKey`. The file must be ' +
  "a chat attachment uploaded by the sender's own organization; anything else is rejected. A " +
  'message needs text, an attachment, or both.';

/** OpenAPI registration for project chat (customer + vendor). */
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
};
