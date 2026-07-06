import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { bomFileSchema } from './bom.schema.js';

/** OpenAPI registration for the BOM file routes. */
export const registerBomDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/orgs/{orgId}/bom-files/{id}',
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
};
