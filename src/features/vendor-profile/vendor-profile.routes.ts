import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { vendorProfileController } from './vendor-profile.controller.js';
import {
  createVendorProfileSchema,
  updateVendorProfileSchema,
} from './vendor-profile.schema.js';

/**
 * The vendor's own profile — mounted at /api/v1/vendor/orgs/:orgId/profile.
 *
 *   POST /   create the profile + its service offerings -> 201
 *   GET  /   read the profile with its active offerings
 *   PUT  /   update the profile: replace-per-section common + sync offerings
 *
 * OWNER-ONLY, all three. The profile is the company's commercial and financial identity —
 * bank account, tax numbers, signed NDAs — so reading it is as sensitive as writing it, and
 * the gate sits on the router rather than being repeated per route.
 *
 * Org-scoped: `loadMembership` resolves the caller's vendor membership for `:orgId`, and the
 * controller uses that membership's orgId as the scope — so a caller only ever touches their
 * own org's profile. `mergeParams` so `:orgId` reaches loadMembership.
 */
export const vendorProfileRoutes = Router({ mergeParams: true });

vendorProfileRoutes.use(authenticate, loadMembership);

vendorProfileRoutes.post(
  '/',
  checkPermission(PERMISSIONS.VENDOR_PROFILE.CREATE, { legacyOwnerOnly: true }),
  validateBody(createVendorProfileSchema),
  vendorProfileController.create,
);

vendorProfileRoutes.get(
  '/',
  checkPermission(PERMISSIONS.VENDOR_PROFILE.VIEW, { legacyOwnerOnly: true }),
  vendorProfileController.get,
);

vendorProfileRoutes.put(
  '/',
  checkPermission(PERMISSIONS.VENDOR_PROFILE.UPDATE, { legacyOwnerOnly: true }),
  validateBody(updateVendorProfileSchema),
  vendorProfileController.update,
);
