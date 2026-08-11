import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { bomFileSchema, updateBomSchema } from './bom.schema.js';

/** OpenAPI registration for the BOM file routes. */
export const registerBomDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/bom-files/{id}',
    tags: ['BOM'],
    summary: 'Get a BOM file and its parsed JSON',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('BOM file', bomFileSchema),
      400: errorResponse('Invalid id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('BOM file not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/bom-files/{id}',
    tags: ['BOM'],
    summary: 'Save the client-edited BOM (updated_bom)',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
      body: jsonBody(updateBomSchema),
    },
    responses: {
      200: jsonResponse('BOM file', bomFileSchema),
      400: errorResponse('Invalid id or request body'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('BOM file not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
