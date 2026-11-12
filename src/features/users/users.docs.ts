import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { listPlatformUsersQuerySchema, platformUserListSchema } from './users.schema.js';

/** OpenAPI registration for the platform user directory. */
export const registerUsersDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/platform/users',
    tags: ['Users'],
    summary: 'List every user with their organizations and memberships (god-mode, paged)',
    description:
      'Without `search` returns all users, one page at a time (20 by default). `search` ' +
      "matches the user's email, full name, or the name of any organization they belong to. " +
      'Each user carries every membership they hold, whichever one matched.',
    security: [{ bearerAuth: [] }],
    request: { query: listPlatformUsersQuerySchema },
    responses: {
      200: jsonResponse('A page of users', platformUserListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      default: errorResponse('Unexpected error'),
    },
  });
};
