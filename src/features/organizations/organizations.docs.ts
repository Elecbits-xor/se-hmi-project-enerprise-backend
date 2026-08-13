import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import {
  listOrganizationsQuerySchema,
  organizationListSchema,
} from './organizations.schema.js';

/** OpenAPI registration for the platform organizations routes. */
export const registerOrganizationsDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/platform/organizations',
    tags: ['Organizations'],
    summary: 'List every organization on the platform (god-mode, paged)',
    security: [{ bearerAuth: [] }],
    request: {
      query: listOrganizationsQuerySchema,
    },
    responses: {
      200: jsonResponse('A page of organizations', organizationListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      default: errorResponse('Unexpected error'),
    },
  });
};
