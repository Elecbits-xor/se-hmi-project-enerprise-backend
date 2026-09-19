import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { relationshipsController } from './relationships.controller.js';
import { listPartnersQuerySchema } from './relationships.schema.js';

/**
 * Customer-portal relationship routes — the customer's vendors, mounted at
 * /api/v1/customer/orgs/:orgId/vendors. The vendor mirror (its customer list) is in
 * relationships.vendor.routes.ts; both drive the same controller.
 *
 *   GET  /                 a page of the caller's vendors (search, paging) — any member
 *   GET  /:vendorOrgId     one vendor's detail (basics, services, KYC, certs) — any member
 *   POST /:id/remove       soft-delete a vendor link (status -> removed) — owner
 *
 * There is no create route: a link comes into existence only when the vendor accepts a
 * partner invite, so adding a vendor means POSTing to /vendor-invites (features/org-invites).
 * This router is the `org_relationships` resource — read and remove.
 *
 * Org-scoped: `loadMembership` resolves the caller's membership for the path `:orgId`, and
 * the controller uses that membership's orgId as the customer side of the link. Reading is
 * open to any member; dropping a vendor is a company-wide commitment, so it's owner-only.
 */
export const customerVendorRoutes = Router({ mergeParams: true });

customerVendorRoutes.use(authenticate, loadMembership);

customerVendorRoutes.get(
  '/',
  checkPermission(PERMISSIONS.VENDOR_LINK.VIEW),
  validateQuery(listPartnersQuerySchema),
  relationshipsController.listVendors,
);

// One vendor's detail — keyed by the vendor ORG id. Any member may read.
customerVendorRoutes.get(
  '/:vendorOrgId',
  checkPermission(PERMISSIONS.VENDOR_LINK.VIEW),
  relationshipsController.getVendorDetail,
);

customerVendorRoutes.post(
  '/:id/remove',
  checkPermission(PERMISSIONS.VENDOR_LINK.REMOVE, { legacyOwnerOnly: true }),
  relationshipsController.removeVendor,
);
