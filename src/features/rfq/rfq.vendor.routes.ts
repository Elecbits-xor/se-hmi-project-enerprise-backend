import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { rfqController } from './rfq.controller.js';
import { rfqInboxQuerySchema } from './rfq.schema.js';

/**
 * Vendor-portal RFQ routes, mounted at /api/v1/vendor/orgs/:orgId/rfq.
 *
 *   GET /                       the vendor's RFQ inbox (filter ?status, ?search, paged)
 *   GET /projects/:projectId    a shared project's full spec (gated by resolveInvitedVendor)
 *
 * Open to any member of the vendor org (read-only). The chain runs authenticate ->
 * loadMembership -> (validateQuery ->) controller. `mergeParams` so `:orgId` from the parent
 * mount reaches loadMembership, which resolves the caller's VENDOR-face membership.
 */
export const vendorRfqRoutes = Router({ mergeParams: true });

vendorRfqRoutes.use(authenticate, loadMembership);

vendorRfqRoutes.get(
  '/',
  checkPermission(PERMISSIONS.RFQ.VIEW),
  validateQuery(rfqInboxQuerySchema),
  rfqController.listInbox,
);

vendorRfqRoutes.get(
  '/projects/:projectId',
  checkPermission(PERMISSIONS.RFQ.VIEW),
  rfqController.viewProject,
);
