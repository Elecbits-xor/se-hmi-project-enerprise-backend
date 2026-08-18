import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { signupSchema } from '../auth/auth.schema.js';
import {
  addVendorResultSchema,
  addVendorSchema,
  createVendorInviteSchema,
  listSentInvitesQuerySchema,
  listVendorsQuerySchema,
  onboardingSignupResultSchema,
  orgInvitePreviewSchema,
  sentVendorInviteListSchema,
  sentVendorInviteSchema,
  vendorListSchema,
  vendorRelationshipSchema,
} from './relationships.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });
const idParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });
const tokenParam = z.object({ token: z.string() });

/** OpenAPI registration for the customer-side relationship routes (the vendor list + add). */
export const registerRelationshipsDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/vendors',
    tags: ['Vendors'],
    summary: "List the customer's vendors (search, status filter, paged)",
    description:
      'Vendors this org sources from. Omit `status` to list every current vendor ' +
      "(all but 'removed'); pass one to narrow to a lifecycle state.",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listVendorsQuerySchema },
    responses: {
      200: jsonResponse('A page of vendors', vendorListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/vendors',
    tags: ['Vendors'],
    summary:
      'Add a vendor by email (link an existing vendor, or invite a new one) — owner',
    description:
      'Identified by email, never a typed org name. Returns `linked` (existing vendor ' +
      'linked, pending) or `invited` (onboarding invite sent) with 201; returns `ambiguous` ' +
      'with candidate vendor orgs and 409 when the email belongs to several — resend with ' +
      '`vendorOrgId`. A vendor already added is a 409 conflict.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, body: jsonBody(addVendorSchema) },
    responses: {
      201: jsonResponse(
        'Linked an existing vendor, or sent an invite',
        addVendorResultSchema,
      ),
      400: errorResponse('Validation error, or vendorOrgId not a vendor for this email'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not an owner of this organization'),
      409: jsonResponse(
        'Ambiguous match (pick a vendorOrgId), or already added',
        addVendorResultSchema,
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/vendors/{id}/remove',
    tags: ['Vendors'],
    summary: 'Remove a vendor — owner (soft-delete: status -> removed)',
    description:
      "Soft-delete: the relationship row stays (status becomes 'removed') so history " +
      'survives and re-adding later reactivates it. Returns the updated vendor.',
    security: [{ bearerAuth: [] }],
    request: { params: idParam },
    responses: {
      200: jsonResponse('The removed vendor', vendorRelationshipSchema),
      400: errorResponse('Invalid vendor id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not an owner, or the default platform vendor (cannot be removed)',
      ),
      404: errorResponse('Vendor not found'),
      409: errorResponse('Vendor is already removed'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/vendor-invites',
    tags: ['Vendors'],
    summary: 'Invite a vendor by email — owner (Plan B: always creates an invite)',
    description:
      'Identified by email only — the invitee picks their own org when accepting, so no vendor ' +
      'org is resolved or linked here. `services` is the requested-services ask carried on the ' +
      'invite. Re-inviting the same email revokes the prior pending invite. Direction ' +
      "(invitee_role = 'vendor') is fixed by the customer tree, never sent in the body.",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, body: jsonBody(createVendorInviteSchema) },
    responses: {
      201: jsonResponse('The created vendor invite', sentVendorInviteSchema),
      400: errorResponse('Validation error'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not an owner of this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/vendor-invites',
    tags: ['Vendors'],
    summary: 'List vendor onboarding invites this org has sent (search, status, paged)',
    description:
      'Off-platform vendors invited but not yet linked — they do NOT appear in the vendor ' +
      'list until they onboard. Filter by `status` (pending/accepted/revoked) or `search` (email).',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listSentInvitesQuerySchema },
    responses: {
      200: jsonResponse('A page of sent invites', sentVendorInviteListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/vendor-invites/{id}/revoke',
    tags: ['Vendors'],
    summary: 'Revoke a pending vendor invite — owner',
    security: [{ bearerAuth: [] }],
    request: { params: idParam },
    responses: {
      200: jsonResponse('The revoked invite', sentVendorInviteSchema),
      400: errorResponse('Invalid invite id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not an owner of this organization'),
      404: errorResponse('Invite not found'),
      409: errorResponse('Invite is not pending (already accepted or revoked)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/vendor/invites/{token}',
    tags: ['Vendor Onboarding'],
    summary: 'Preview an onboarding invite (public, token-based)',
    description:
      'Shown when an invited off-platform vendor opens the emailed link. `userExists` tells ' +
      'the client to sign up (new) vs log in + accept (existing); `usable` = pending and not ' +
      'expired. Signup/accept endpoints follow.',
    request: { params: tokenParam },
    responses: {
      200: jsonResponse('Invite preview', orgInvitePreviewSchema),
      404: errorResponse('Invite not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/vendor/invites/{token}/signup',
    tags: ['Vendor Onboarding'],
    summary: 'Sign up as an invited vendor — creates the org + relationship (public)',
    description:
      'The invited email (which must match the invite) creates a vendor org from `orgName`, ' +
      'consumes the invite, and forms the relationship at `pending_approval`. A verification ' +
      'code is emailed — finish via the normal /vendor/auth/confirm.',
    request: { params: tokenParam, body: jsonBody(signupSchema) },
    responses: {
      201: jsonResponse(
        'Account created; verification code sent',
        onboardingSignupResultSchema,
      ),
      400: errorResponse('Validation error, invalid org name, or wrong invite type'),
      403: errorResponse('Invite was sent to a different email'),
      404: errorResponse('Invite not found'),
      409: errorResponse('Account exists, org name taken, or invite already used'),
      410: errorResponse('Invite expired, revoked, or already accepted'),
      default: errorResponse('Unexpected error'),
    },
  });
};
