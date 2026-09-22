import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { organizationsController } from './organizations.controller.js';
import { createOrgSchema, updateOrgProfileSchema } from './organizations.schema.js';

/**
 * The caller's own organization profile — the "Company" tab — mounted at the org
 * root: /api/v1/customer/orgs/:orgId.
 *
 *   GET   /   the org profile (any member of the org)
 *   PATCH /   update it (owner only)
 *
 * Org-scoped: `loadMembership` resolves the caller's membership for the path
 * `:orgId`, and the controller uses that membership's orgId as the scope, so a
 * caller can only ever read/write their own org. Editing is a company-wide change,
 * so it's limited to owners; everyone else on the org gets read-only.
 *
 * Auth middleware is attached PER ROUTE, not via `router.use(...)`, on purpose: this
 * router answers at the org root (`/`), and a router-level `.use` would fire for every
 * request that merely falls THROUGH this router on its way to another root-mounted one
 * (e.g. billing's /billing-profiles), running loadMembership an extra time. Per-route
 * middleware only runs when GET/PATCH `/` actually matches. Mounted before billing in
 * the composition root so the org-root request matches here and never enters billing.
 */
export const orgProfileRoutes = Router({ mergeParams: true });

orgProfileRoutes.get(
  '/',
  authenticate,
  loadMembership,
  checkPermission(PERMISSIONS.ORGANIZATION.VIEW),
  organizationsController.getOrg,
);
orgProfileRoutes.patch(
  '/',
  authenticate,
  loadMembership,
  checkPermission(PERMISSIONS.ORGANIZATION.UPDATE, { legacyOwnerOnly: true }),
  validateBody(updateOrgProfileSchema),
  organizationsController.updateOrg,
);

/**
 * Create a new organization — account-level (mounted at /api/v1/{portal}/orgs, no `:orgId`):
 *
 *   POST /   { name }  -> 201 OrgProfile   (caller becomes owner on this portal's face)
 *
 * Auth is per-route (not `router.use`) so this router can share the `/orgs` prefix with the
 * org-scoped tree (`/orgs/:orgId`) without its middleware firing on those fall-through requests.
 */
export const orgCreateRoutes = Router();

orgCreateRoutes.post(
  '/',
  authenticate,
  validateBody(createOrgSchema),
  organizationsController.createOrg,
);

/**
 * Customer-portal-only: a customer owner enabling the VENDOR face on their org (making it
 * two-faced). Org-level, so it lives here, not in members. Mounted at the org root (a sibling
 * of /members), so it's its own router; the vendor mirror is in organizations.vendor.routes.ts.
 *
 *   POST /customer/orgs/:orgId/enable-vendor-face   (customer owner → adds the vendor face)
 *
 * Gated on the CURRENT (customer) face: `loadMembership` binds it, `requireOwner` proves
 * ownership; the handler then adds the owner membership on the vendor face. Per-route auth so
 * the router can sit at the org root without firing on fall-through requests.
 */
export const enableVendorFaceRoutes = Router({ mergeParams: true });

enableVendorFaceRoutes.post(
  '/enable-vendor-face',
  authenticate,
  loadMembership,
  checkPermission(PERMISSIONS.ORGANIZATION.ENABLE_FACE, { legacyOwnerOnly: true }),
  organizationsController.enableVendorFace,
);
