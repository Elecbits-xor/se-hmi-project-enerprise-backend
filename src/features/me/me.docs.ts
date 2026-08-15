import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { PORTAL_TYPES } from '../../shared/constants/constants.js';
import { meProfileSchema, updateProfileSchema } from './me.schema.js';

/**
 * OpenAPI registration for the `/me` route. Every portal tree mounts it, so the
 * paths are generated from PORTAL_TYPES — the same pattern as auth.docs.ts, and
 * for the same reason: a front door can't go live undocumented.
 *
 * The response shape is identical everywhere; what differs is the contents, since
 * `memberships` is filtered to the portal the request arrived through.
 */
export const registerMeDocs = (registry: OpenAPIRegistry): void => {
  for (const portal of PORTAL_TYPES) {
    registry.registerPath({
      method: 'get',
      path: `/${portal}/me`,
      tags: [`Me (${portal})`],
      summary: `Get the current user and their ${portal} memberships`,
      description:
        'Memberships are scoped to this portal. An empty list means the caller ' +
        'holds no membership on this front door, even if they have one elsewhere.',
      security: [{ bearerAuth: [] }],
      responses: {
        200: jsonResponse('Profile', meProfileSchema),
        401: errorResponse('Missing, invalid, or expired token'),
        404: errorResponse('User not found'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'patch',
      path: `/${portal}/me`,
      tags: [`Me (${portal})`],
      summary: 'Update the current user profile (e.g. full name)',
      security: [{ bearerAuth: [] }],
      request: { body: jsonBody(updateProfileSchema) },
      responses: {
        200: jsonResponse('Updated profile', meProfileSchema),
        400: errorResponse('Validation error'),
        401: errorResponse('Missing, invalid, or expired token'),
        404: errorResponse('User not found'),
        default: errorResponse('Unexpected error'),
      },
    });
  }
};
