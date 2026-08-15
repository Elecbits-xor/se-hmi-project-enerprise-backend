import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { orgMemberSchema, updateMemberRoleSchema } from './members.schema.js';

const orgIdParam = z.object({ orgId: z.string().uuid() });
const memberParam = orgIdParam.extend({ membershipId: z.string().uuid() });

/** OpenAPI registration for the members (roster) routes. */
export const registerMembersDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/members',
    tags: ['Members'],
    summary: "List the org's members (owner only)",
    security: [{ bearerAuth: [] }],
    request: { params: orgIdParam },
    responses: {
      200: jsonResponse('The org roster', z.array(orgMemberSchema)),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not the org owner'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/members/{membershipId}',
    tags: ['Members'],
    summary: "Change a member's role (owner only)",
    security: [{ bearerAuth: [] }],
    request: { params: memberParam, body: jsonBody(updateMemberRoleSchema) },
    responses: {
      200: jsonResponse('The updated member', orgMemberSchema),
      400: errorResponse('Invalid id or request body'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not the org owner'),
      404: errorResponse('Member not found'),
      409: errorResponse('Cannot demote the last owner'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/customer/orgs/{orgId}/members/{membershipId}',
    tags: ['Members'],
    summary: 'Remove a member (owner only)',
    security: [{ bearerAuth: [] }],
    request: { params: memberParam },
    responses: {
      204: { description: 'Removed' },
      400: errorResponse('Invalid id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not the org owner'),
      404: errorResponse('Member not found'),
      409: errorResponse('Cannot remove the last owner'),
      default: errorResponse('Unexpected error'),
    },
  });
};
