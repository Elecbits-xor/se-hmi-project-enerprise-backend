import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { organizationsController } from './organizations.controller.js';
import { listOrganizationsQuerySchema } from './organizations.schema.js';

/**
 * Organizations routes for the ADMIN console — mounted at /api/v1/admin/orgs.
 *
 *   GET /   every organization on the platform (search, paged)
 *
 * Account-level, with no `:orgId`: the console's org picker. `loadAdminOrgAccess` needs an org in
 * the path, so only `authenticate` runs here and the service checks that the caller administers
 * at least one admin-enabled org before returning anything.
 */
export const adminOrganizationsRoutes = Router();

adminOrganizationsRoutes.get(
  '/',
  authenticate,
  validateQuery(listOrganizationsQuerySchema),
  organizationsController.listOrganizationsForAdmin,
);
