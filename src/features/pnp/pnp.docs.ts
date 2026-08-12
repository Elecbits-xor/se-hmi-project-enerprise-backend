import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { pnpFileSchema, updatePnpSchema } from './pnp.schema.js';

/** OpenAPI registration for the PNP file routes. */
export const registerPnpDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/pnp-files/{id}',
    tags: ['PNP'],
    summary: 'Get a Pick & Place file and a presigned download URL',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('PNP file', pnpFileSchema),
      400: errorResponse('Invalid id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Pick & Place file not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/pnp-files/{id}',
    tags: ['PNP'],
    summary: 'Save the client-edited placements (updated_pnp)',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
      body: jsonBody(updatePnpSchema),
    },
    responses: {
      200: jsonResponse('PNP file', pnpFileSchema),
      400: errorResponse('Invalid id or request body'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Pick & Place file not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Platform (god-mode): view/edit any customer org's Pick & Place file (org from the path).
  registry.registerPath({
    method: 'get',
    path: '/platform/organizations/{orgId}/pnp-files/{id}',
    tags: ['Platform'],
    summary: "Get any org's Pick & Place file and a presigned download URL — god-mode",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('PNP file', pnpFileSchema),
      400: errorResponse('Invalid organization or PNP file id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization or Pick & Place file not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/platform/organizations/{orgId}/pnp-files/{id}',
    tags: ['Platform'],
    summary: 'Save the edited placements for any org (updated_pnp) — god-mode',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
      body: jsonBody(updatePnpSchema),
    },
    responses: {
      200: jsonResponse('PNP file', pnpFileSchema),
      400: errorResponse('Invalid id or request body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization or Pick & Place file not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
