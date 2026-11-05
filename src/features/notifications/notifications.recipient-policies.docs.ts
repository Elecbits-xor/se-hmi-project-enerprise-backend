import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import {
  recipientPoliciesSchema,
  updateRecipientPoliciesSchema,
} from './notifications.recipient-policies.schema.js';

/** OpenAPI registration for the platform's recipient policies. */
export const registerRecipientPoliciesDocs = (registry: OpenAPIRegistry): void => {
  const tags = ['Notifications (platform)'];
  const path = '/platform/notification-recipient-policies';
  const common = {
    401: errorResponse('Not authenticated'),
    403: errorResponse('Not platform staff'),
    default: errorResponse('Unexpected error'),
  };

  registry.registerPath({
    method: 'get',
    path,
    tags,
    summary: 'Get who receives each notification',
    description:
      '`strategies` lists every recipient strategy with its label. `categories` lists every ' +
      'category with its notifications; each gives the `recipientPortals` whose inbox it lands ' +
      'in, its `supported` strategies, its `default` per channel, what the platform `selected` ' +
      '(null = the default) and the `effective` strategies the processor uses. ' +
      '`recipientPortals` is for grouping only: strategies are relative to whoever acted, so ' +
      'the stored choice has no customer/vendor split.',
    security: [{ bearerAuth: [] }],
    responses: {
      200: jsonResponse('The recipient policies', recipientPoliciesSchema),
      ...common,
    },
  });

  registry.registerPath({
    method: 'patch',
    path,
    tags,
    summary: 'Choose who receives notifications (platform owner)',
    description:
      'Each change names a notification and, per channel, a list of strategies (combined), or ' +
      'null to go back to its default; a channel left out keeps its choice. Lists cannot be ' +
      'empty: switching a notification off is done in notification settings. The batch is all ' +
      'or nothing: an unknown notification or a strategy it does not support is a 422 and ' +
      'nothing is changed.',
    security: [{ bearerAuth: [] }],
    request: { body: jsonBody(updateRecipientPoliciesSchema) },
    responses: {
      200: jsonResponse(
        'The recipient policies after the change',
        recipientPoliciesSchema,
      ),
      400: errorResponse('Invalid body'),
      422: errorResponse('Unknown notification, or a strategy it does not support'),
      ...common,
      403: errorResponse('Not platform staff, or not a platform owner'),
    },
  });
};
