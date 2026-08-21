import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership, requireRole } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { vendorProfileController } from './vendor-profile.controller.js';
import {
  createVendorProfileSchema,
  updateVendorProfileSchema,
} from './vendor-profile.schema.js';

/**
 * The vendor's own profile — mounted at /api/v1/vendor/orgs/:orgId/profile.
 *
 *   POST /   create the profile + its service offerings (owner only) -> 201
 *   GET  /   read the profile with its active offerings (any vendor member)
 *   PUT  /   update the profile (owner only): replace-per-section common + sync offerings
 *
 * Org-scoped: `loadMembership` resolves the caller's vendor membership for `:orgId`, and the
 * controller uses that membership's orgId as the scope — so a caller only ever touches their
 * own org's profile. Creating is a company-level commitment, so it's owner-only; reading is
 * open to any vendor member. `mergeParams` so `:orgId` reaches loadMembership.
 */
export const vendorProfileRoutes = Router({ mergeParams: true });

vendorProfileRoutes.post(
  '/',
  authenticate,
  loadMembership,
  requireRole('owner'),
  validateBody(createVendorProfileSchema),
  vendorProfileController.create,
);

vendorProfileRoutes.get('/', authenticate, loadMembership, vendorProfileController.get);

vendorProfileRoutes.put(
  '/',
  authenticate,
  loadMembership,
  requireRole('owner'),
  validateBody(updateVendorProfileSchema),
  vendorProfileController.update,
);
