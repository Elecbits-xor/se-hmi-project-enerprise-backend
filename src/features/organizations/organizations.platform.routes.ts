import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership } from '../../middleware/authorize.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { organizationsController } from './organizations.controller.js';
import { listOrganizationsQuerySchema } from './organizations.schema.js';

/**
 * Organizations routes for the PLATFORM portal — mounted at /api/v1/platform/organizations.
 *
 *   GET /   list every organization on the platform (search, paged) — god-mode
 *
 * Cross-tenant by design (no `:orgId` in the path), so the chain uses
 * `loadPlatformMembership` rather than the org-scoped `loadMembership`:
 * authenticate -> loadPlatformMembership -> validateQuery -> controller.
 */
export const organizationsRoutes = Router();

organizationsRoutes.use(authenticate, loadPlatformMembership);

organizationsRoutes.get(
  '/',
  validateQuery(listOrganizationsQuerySchema),
  organizationsController.listOrganizations,
);
