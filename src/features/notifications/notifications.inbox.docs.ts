import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { INBOX_PORTALS } from './notifications.constants.js';
import { registerRecipientPoliciesDocs } from './notifications.recipient-policies.docs.js';
import { registerNotificationSettingsDocs } from './notifications.settings.docs.js';
import {
  inboxListQuerySchema,
  markReadResultSchema,
  markReadSchema,
  notificationListSchema,
  unreadCountSchema,
} from './notifications.inbox.schema.js';

const orgIdParam = z.object({ orgId: z.string().uuid() });

/** OpenAPI registration for the notification inbox, per portal that mounts it, the
 *  notification settings and the platform's recipient policies. */
export const registerNotificationsDocs = (registry: OpenAPIRegistry): void => {
  registerNotificationSettingsDocs(registry);
  registerRecipientPoliciesDocs(registry);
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
      description:
        'Newest first, or oldest first with `sort=oldest`. `unread=true` limits the page to ' +
        'unread ones. `search` matches words in ' +
        'the title or body (a PO number, a company, a reason). `from` and `to` (`YYYY-MM-DD`, ' +
        'either may be left out) keep notifications from the start of `from` to the end of `to`, ' +
        'each a whole day in India (IST); `from` after `to` is a 400. Filters combine, and ' +
        '`pagination.total` counts what they match.',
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
