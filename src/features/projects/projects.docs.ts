import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { listProjectsQuerySchema, projectListSchema } from './projects.schema.js';

/** OpenAPI registration for the projects routes. */
export const registerProjectsDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/projects',
    tags: ['Projects'],
    summary: "List the org's projects (filter by type, paged)",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      query: listProjectsQuerySchema,
    },
    responses: {
      200: jsonResponse('A page of projects', projectListSchema),
      400: errorResponse('Invalid organization id or query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      default: errorResponse('Unexpected error'),
    },
  });
};
