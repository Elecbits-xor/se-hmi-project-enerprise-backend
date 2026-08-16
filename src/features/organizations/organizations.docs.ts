import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  listOrganizationsQuerySchema,
  organizationListSchema,
  orgProfileSchema,
  updateOrgProfileSchema,
} from './organizations.schema.js';

const orgIdParam = z.object({ orgId: z.string().uuid() });

/** OpenAPI registration for the organizations routes (platform list + own-org profile). */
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

  // The own-org profile is the same company row on either face (one company, one profile —
  // like billing/addresses), so it's mounted on both trees and documented per portal.
  for (const portal of ['customer', 'vendor'] as const) {
    registry.registerPath({
      method: 'get',
      path: `/${portal}/orgs/{orgId}`,
      tags: ['Organizations'],
      summary: "Get the caller's own organization profile (the Company tab)",
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam },
      responses: {
        200: jsonResponse('Organization profile', orgProfileSchema),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of this organization'),
        404: errorResponse('Organization not found'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'patch',
      path: `/${portal}/orgs/{orgId}`,
      tags: ['Organizations'],
      summary: 'Update the organization profile (owner only)',
      description:
        'Company metadata only. `name` and `slug` are not editable here — renaming an ' +
        'org is a separate operation, since slug is the signup dedupe key.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam, body: jsonBody(updateOrgProfileSchema) },
      responses: {
        200: jsonResponse('Updated profile', orgProfileSchema),
        400: errorResponse('Validation error'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Insufficient role (owner required)'),
        404: errorResponse('Organization not found'),
        default: errorResponse('Unexpected error'),
      },
    });
  }
};
