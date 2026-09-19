import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { organizationsController } from './organizations.controller.js';

/**
 * Vendor-portal-only org route (mirrors assembly.vendor.routes.ts): a vendor owner enabling the
 * CUSTOMER face on their org. The customer-side mirror (enable-vendor-face) is in
 * organizations.routes.ts.
 *
 *   POST /vendor/orgs/:orgId/enable-customer-face   (vendor owner → adds the customer face)
 *
 * Gated on the CURRENT (vendor) face: `loadMembership` binds it, `requireOwner` proves
 * ownership; the handler then adds the owner membership on the customer face. Per-route auth so
 * the router can sit at the org root without firing on fall-through requests.
 */
export const enableCustomerFaceRoutes = Router({ mergeParams: true });

enableCustomerFaceRoutes.post(
  '/enable-customer-face',
  authenticate,
  loadMembership,
  checkPermission(PERMISSIONS.ORGANIZATION.ENABLE_FACE, { legacyOwnerOnly: true }),
  organizationsController.enableCustomerFace,
);
