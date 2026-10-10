import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  adminPortalStatusSchema,
  createOrgSchema,
  enabledFaceSchema,
  listOrganizationsQuerySchema,
  organizationListSchema,
  orgProfileSchema,
  setAdminPortalSchema,
  updateOrgProfileSchema,
} from './organizations.schema.js';

const orgIdParam = z.object({ orgId: z.string().uuid() });

/** OpenAPI registration for the organizations routes (platform list + own-org profile). */
export const registerOrganizationsDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'patch',
    path: '/platform/organizations/{orgId}/admin-portal',
    tags: ['Organizations'],
    summary: "Switch an organization's admin portal on or off (platform staff)",
    description:
      'Turning it on requires the organization to have both a customer and a vendor ' +
      'membership; otherwise 422 ADMIN_PORTAL_REQUIRES_BOTH_FACES, with which faces exist in ' +
      '`details`. Turning it off is always allowed.',
    security: [{ bearerAuth: [] }],
    request: { params: orgIdParam, body: jsonBody(setAdminPortalSchema) },
    responses: {
      200: jsonResponse(
        'The admin portal switch after the change',
        adminPortalStatusSchema,
      ),
      400: errorResponse('Invalid organization id or body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization not found'),
      422: errorResponse('The organization lacks a customer or a vendor membership'),
      default: errorResponse('Unexpected error'),
    },
  });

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

  registry.registerPath({
    method: 'get',
    path: '/admin/orgs',
    tags: ['Organizations'],
    summary: 'List every organization on the platform (admin console, paged)',
    description:
      'For a caller who belongs to at least one org with the admin portal enabled. ' +
      'Returns all organizations, not only the ones the caller is a member of.',
    security: [{ bearerAuth: [] }],
    request: {
      query: listOrganizationsQuerySchema,
    },
    responses: {
      200: jsonResponse('A page of organizations', organizationListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('The caller administers no org'),
      default: errorResponse('Unexpected error'),
    },
  });

  // The own-org profile is the same company row on either face (one company, one profile —
  // like billing/addresses), so it's mounted on both trees and documented per portal.
  for (const portal of ['customer', 'vendor'] as const) {
    registry.registerPath({
      method: 'post',
      path: `/${portal}/orgs`,
      tags: ['Organizations'],
      summary: 'Create a new organization (caller becomes its owner on this face)',
      description:
        'For a logged-in user — the account already exists (unlike signup). The owner face is ' +
        'this portal (customer/vendor). Company profile is filled later via PATCH.',
      security: [{ bearerAuth: [] }],
      request: { body: jsonBody(createOrgSchema) },
      responses: {
        201: jsonResponse('The created organization', orgProfileSchema),
        400: errorResponse('Validation error or invalid org name'),
        401: errorResponse('Missing, invalid, or expired token'),
        409: errorResponse('An organization with this name already exists'),
        default: errorResponse('Unexpected error'),
      },
    });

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

    // Enabling the OTHER face on the org (making it two-faced): the customer tree exposes
    // enable-vendor-face, the vendor tree enable-customer-face. Gated on owning the current face.
    const otherFace = portal === 'customer' ? 'vendor' : 'customer';
    registry.registerPath({
      method: 'post',
      path: `/${portal}/orgs/{orgId}/enable-${otherFace}-face`,
      tags: ['Organizations'],
      summary: `Enable the ${otherFace} face on the caller's org (owner only)`,
      description:
        `Adds a second membership face so the same organization can also operate as a ` +
        `${otherFace}. The caller must own the current (${portal}) face. Idempotency is not ` +
        `implied — a repeat call returns 409 once the ${otherFace} face already exists.`,
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam },
      responses: {
        201: jsonResponse(`The newly enabled ${otherFace} face`, enabledFaceSchema),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Insufficient role (owner required)'),
        409: errorResponse(`The ${otherFace} face is already enabled on this org`),
        default: errorResponse('Unexpected error'),
      },
    });
  }
};
