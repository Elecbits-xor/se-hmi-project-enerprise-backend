import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { INBOX_PORTALS } from './notifications.constants.js';
import {
  orgNotificationSettingsSchema,
  platformNotificationSettingsSchema,
  updateOrgNotificationSettingsSchema,
  updatePlatformNotificationSettingsSchema,
} from './notifications.settings.schema.js';

const orgIdParam = z.object({ orgId: z.string().uuid() });

/** OpenAPI registration for the notification settings: per portal for orgs, plus the platform. */
export const registerNotificationSettingsDocs = (registry: OpenAPIRegistry): void => {
  for (const portal of INBOX_PORTALS) {
    const tags = [`Notifications (${portal})`];
    const path = `/${portal}/orgs/{orgId}/notification-settings`;
    const common = {
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of this organization'),
      default: errorResponse('Unexpected error'),
    };

    registry.registerPath({
      method: 'get',
      path,
      tags,
      summary: "Get this org's notification switch",
      description:
        `Whether this org's ${portal} side receives notifications in-app and by email. Both are ` +
        'on until an owner switches them off. Mandatory notifications go out regardless, and ' +
        'the platform may have switched some off for everyone.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam },
      responses: {
        200: jsonResponse('The switch', orgNotificationSettingsSchema),
        ...common,
      },
    });

    registry.registerPath({
      method: 'patch',
      path,
      tags,
      summary: "Switch this org's notifications on or off (owner)",
      description:
        `Switches the whole notification system for this org's ${portal} side, per channel. ` +
        'Send `inApp`, `email` or both; a channel left out keeps its state. Single ' +
        'notifications and categories are switched by the platform only.',
      security: [{ bearerAuth: [] }],
      request: {
        params: orgIdParam,
        body: jsonBody(updateOrgNotificationSettingsSchema),
      },
      responses: {
        200: jsonResponse('The switch after the change', orgNotificationSettingsSchema),
        400: errorResponse('Invalid body'),
        ...common,
        403: errorResponse('Not a member of this organization, or not its owner'),
      },
    });
  }

  const tags = ['Notifications (platform)'];
  const path = '/platform/notification-settings';
  const common = {
    401: errorResponse('Not authenticated'),
    403: errorResponse('Not platform staff'),
    default: errorResponse('Unexpected error'),
  };

  registry.registerPath({
    method: 'get',
    path,
    tags,
    summary: 'Get the platform-wide notification switches',
    description:
      'Two lists, `customer` and `vendor`: the switches for notifications received on each ' +
      'portal. Each lists every category with its category-level state and the notifications ' +
      'of that category that portal receives (empty when none yet), each with its effective ' +
      'state. Everything is on until switched off.',
    security: [{ bearerAuth: [] }],
    responses: {
      200: jsonResponse('The switches', platformNotificationSettingsSchema),
      ...common,
    },
  });

  registry.registerPath({
    method: 'patch',
    path,
    tags,
    summary: 'Switch notification categories or single notifications (platform owner)',
    description:
      'Each change names the recipient `portalType` it applies to. `eventType: "*"` switches a ' +
      'whole category on that portal; an event type switches that notification only. Applies ' +
      'to every org, and no org can turn it back on. A change with both channels on clears the ' +
      'switch. The batch is all or nothing: an unknown notification, one outside its category, ' +
      'one switched on a portal that never receives it, or switching a mandatory one off is a ' +
      '422 and nothing is changed.',
    security: [{ bearerAuth: [] }],
    request: { body: jsonBody(updatePlatformNotificationSettingsSchema) },
    responses: {
      200: jsonResponse(
        'The switches after the change',
        platformNotificationSettingsSchema,
      ),
      400: errorResponse('Invalid body'),
      422: errorResponse('Unknown or mandatory notification'),
      ...common,
      403: errorResponse('Not platform staff, or not a platform owner'),
    },
  });
};
