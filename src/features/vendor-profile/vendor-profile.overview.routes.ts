import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { vendorProfileController } from './vendor-profile.controller.js';

/**
 * The vendor home page — mounted at /api/v1/vendor/orgs/:orgId/overview.
 *
 *   GET /   counters, recent activity and this month's performance across the vendor modules
 *
 * Its own router rather than a path on the profile router: the profile is mounted at /profile
 * and gated on the profile's keys, which guard bank and tax data this summary never returns.
 * `mergeParams` so `:orgId` reaches loadMembership.
 */
export const vendorOverviewRoutes = Router({ mergeParams: true });

vendorOverviewRoutes.use(authenticate, loadMembership);

vendorOverviewRoutes.get(
  '/',
  checkPermission(PERMISSIONS.VENDOR_OVERVIEW.VIEW),
  vendorProfileController.overview,
);
