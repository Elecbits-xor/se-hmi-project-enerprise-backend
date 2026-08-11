import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { meProfileSchema } from './me.schema.js';

/** OpenAPI registration for the `/me` route. */
export const registerMeDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/me',
    tags: ['Me'],
    summary: 'Get the current user and their memberships',
    security: [{ bearerAuth: [] }],
    responses: {
      200: jsonResponse('Profile', meProfileSchema),
      401: errorResponse('Missing, invalid, or expired token'),
      404: errorResponse('User not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
