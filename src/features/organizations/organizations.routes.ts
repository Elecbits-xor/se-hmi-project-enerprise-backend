import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership, requireRole } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { organizationsController } from './organizations.controller.js';
import { updateOrgProfileSchema } from './organizations.schema.js';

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

orgProfileRoutes.get('/', authenticate, loadMembership, organizationsController.getOrg);
orgProfileRoutes.patch(
  '/',
  authenticate,
  loadMembership,
  requireRole('owner'),
  validateBody(updateOrgProfileSchema),
  organizationsController.updateOrg,
);
