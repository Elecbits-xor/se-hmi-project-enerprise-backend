import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  inboxListQuerySchema,
  markReadResultSchema,
  markReadSchema,
  notificationListSchema,
  unreadCountSchema,
} from './notifications.inbox.schema.js';

const orgIdParam = z.object({ orgId: z.string().uuid() });

// The portals whose org tree mounts the inbox. The same router serves each, scoped to the
// caller's membership on that face. Platform is absent: no rule notifies platform members yet.
const INBOX_PORTALS = ['customer', 'vendor'] as const;

/** OpenAPI registration for the notification inbox, per portal that mounts it. */
export const registerNotificationsDocs = (registry: OpenAPIRegistry): void => {
  for (const portal of INBOX_PORTALS) {
    const tags = [`Notifications (${portal})`];
    const base = `/${portal}/orgs/{orgId}/notifications`;
    const common = {
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of this organization'),
      default: errorResponse('Unexpected error'),
    };

    registry.registerPath({
      method: 'get',
      path: base,
      tags,
      summary: 'List my notifications in this org',
      description: 'Newest first. `unread=true` limits the page to unread ones.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam, query: inboxListQuerySchema },
      responses: {
        200: jsonResponse('A page of notifications', notificationListSchema),
        400: errorResponse('Invalid query'),
        ...common,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/unread-count`,
      tags,
      summary: 'Count my unread notifications in this org',
      description: 'Cheap enough to poll — the bell badge.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam },
      responses: {
        200: jsonResponse('The unread count', unreadCountSchema),
        ...common,
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${base}/read`,
      tags,
      summary: 'Mark notifications read',
      description:
        "Ids that are already read, or aren't the caller's, are ignored rather than rejected; " +
        '`updated` says how many actually changed.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam, body: jsonBody(markReadSchema) },
      responses: {
        200: jsonResponse(
          'How many changed, and the new unread count',
          markReadResultSchema,
        ),
        400: errorResponse('Invalid body'),
        ...common,
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${base}/read-all`,
      tags,
      summary: 'Mark all my notifications in this org read',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam },
      responses: {
        200: jsonResponse(
          'How many changed, and the new unread count',
          markReadResultSchema,
        ),
        ...common,
      },
    });
  }
};
