import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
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
};
