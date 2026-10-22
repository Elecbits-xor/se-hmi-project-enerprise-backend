import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { actForCustomerQuery, errorResponse, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { gerberFileSchema } from './gerber.schema.js';

/** OpenAPI registration for the Gerber file routes. */
export const registerGerberDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/gerber-files/{id}',
    tags: ['Gerber'],
    summary: 'Get a Gerber file and a presigned download URL',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
      query: actForCustomerQuery,
    },
    responses: {
      200: jsonResponse('Gerber file', gerberFileSchema),
      400: errorResponse('Invalid id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Gerber file not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Platform (god-mode): fetch any customer org's Gerber file (org from the path).
  registry.registerPath({
    method: 'get',
    path: '/platform/organizations/{orgId}/gerber-files/{id}',
    tags: ['Gerber'],
    summary: "Get any org's Gerber file and a presigned download URL — god-mode",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Gerber file', gerberFileSchema),
      400: errorResponse('Invalid organization or Gerber file id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization or Gerber file not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
