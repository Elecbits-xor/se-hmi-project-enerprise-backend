import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership, requireRole } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { signupSchema } from '../auth/auth.schema.js';
import { relationshipsController } from './relationships.controller.js';
import {
  addVendorSchema,
  createVendorInviteSchema,
  listSentInvitesQuerySchema,
  listVendorsQuerySchema,
} from './relationships.schema.js';

/**
 * Customer-side relationship routes, mounted at /api/v1/customer/orgs/:orgId/vendors.
 *
 *   GET  /             a page of the caller's vendors (search, status filter, paging) — any member
 *   POST /             add a vendor (link an existing vendor org, or invite an off-platform one) — owner
 *   POST /:id/remove   soft-delete a vendor link (status -> removed) — owner
 *
 * Org-scoped: `loadMembership` resolves the caller's membership for the path `:orgId`, and
 * the controller uses that membership's orgId as the customer side of the link. Reading is
 * open to any member; adding a vendor is a company-wide commitment, so it's owner-only.
 */
export const customerVendorRoutes = Router({ mergeParams: true });

customerVendorRoutes.use(authenticate, loadMembership);

customerVendorRoutes.get(
  '/',
  validateQuery(listVendorsQuerySchema),
  relationshipsController.listVendors,
);

customerVendorRoutes.post(
  '/',
  requireRole('owner'),
  validateBody(addVendorSchema),
  relationshipsController.addVendor,
);

customerVendorRoutes.post(
  '/:id/remove',
  requireRole('owner'),
  relationshipsController.removeVendor,
);

/**
 * The customer's sent vendor invites, mounted at /api/v1/customer/orgs/:orgId/vendor-invites.
 *
 *   POST /            invite a vendor by email (Plan B: always creates an invite) — owner
 *   GET  /            a page of invites the customer has sent (search, status, paging) — any member
 *   POST /:id/revoke  revoke a pending invite — owner
 *
 * Separate from /vendors because invites live in org_invites (the invitee links their own org
 * only on accept), while /vendors reads org_relationships. Reading is open to any member;
 * creating and revoking are owner-only (company actions). Revoke is a POST (a status change,
 * not a hard delete), mirroring the member-invitations revoke route.
 */
export const customerVendorInviteRoutes = Router({ mergeParams: true });

customerVendorInviteRoutes.use(authenticate, loadMembership);

customerVendorInviteRoutes.post(
  '/',
  requireRole('owner'),
  validateBody(createVendorInviteSchema),
  relationshipsController.createVendorInvite,
);

customerVendorInviteRoutes.get(
  '/',
  validateQuery(listSentInvitesQuerySchema),
  relationshipsController.listInvites,
);

customerVendorInviteRoutes.post(
  '/:id/revoke',
  requireRole('owner'),
  relationshipsController.revokeInvite,
);

/**
 * The invited vendor's onboarding routes (public, token-based), mounted at
 * /api/v1/vendor/invites. The token is the credential — no auth.
 *
 *   GET /:token   preview the invite (who invited, services, usable?) before onboarding
 *
 * Distinct from member invitations (/vendor/invitations) and from the customer's invite
 * management (/customer/orgs/:id/vendor-invites): this is the off-platform vendor turning an
 * org_invite into their own org + a relationship. (Signup/accept come next.)
 */
export const vendorOnboardingRoutes = Router();

vendorOnboardingRoutes.get('/:token', relationshipsController.previewInvite);
vendorOnboardingRoutes.post(
  '/:token/signup',
  validateBody(signupSchema),
  relationshipsController.onboardingSignup,
);
