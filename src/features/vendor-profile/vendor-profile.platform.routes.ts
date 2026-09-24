import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, loadTargetOrg } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { platformVendorProfileController } from './vendor-profile.controller.js';
import {
  listVendorProfilesQuerySchema,
  rejectVendorProfileSchema,
} from './vendor-profile.schema.js';

/**
 * The staff review queue for vendor profiles — mounted at /api/v1/platform/vendor-profiles.
 *
 *   GET /   every vendor org with its review stage, filterable by `stage`, plus per-stage counts
 *
 * Cross-org by nature (no `:orgId`), so the gate is loadPlatformMembership — holding a platform
 * membership IS the capability, and `checkPermission` never appears on this tree.
 */
export const platformVendorProfilesRoutes = Router();

platformVendorProfilesRoutes.use(authenticate, loadPlatformMembership);

platformVendorProfilesRoutes.get(
  '/',
  validateQuery(listVendorProfilesQuerySchema),
  platformVendorProfileController.list,
);

/**
 * One vendor org's profile, from the platform side — mounted at
 * /api/v1/platform/organizations/:orgId/vendor-profile.
 *
 *   GET  /          the full profile with its active offerings
 *   POST /verify    approve a submitted profile (vendorVerified, verified at/by)
 *   POST /reject    decline a submitted profile, with the remark the vendor is shown
 *
 * Only a `submitted` profile can be decided; the repository re-checks that under a row lock, so
 * two reviewers cannot both decide it. `loadTargetOrg` 404s an unknown org before any handler.
 * `mergeParams` so `:orgId` reaches the gate.
 */
export const platformOrgVendorProfileRoutes = Router({ mergeParams: true });

platformOrgVendorProfileRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformOrgVendorProfileRoutes.get('/', platformVendorProfileController.get);

platformOrgVendorProfileRoutes.post('/verify', platformVendorProfileController.verify);

platformOrgVendorProfileRoutes.post(
  '/reject',
  validateBody(rejectVendorProfileSchema),
  platformVendorProfileController.reject,
);
