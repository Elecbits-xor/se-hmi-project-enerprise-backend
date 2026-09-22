import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { projectsController } from './projects.controller.js';
import { listProjectsQuerySchema } from './projects.schema.js';

/**
 * Projects routes (mounted at /api/v1/customer/orgs/:orgId/projects).
 *
 *   GET /   list the org's projects across all kinds (filter by ?type, paged)
 *
 * A cross-type concern, so it lives here rather than under any one project type's
 * feature. Protected: valid token + membership of the org in the path. Chain runs
 * authenticate -> loadMembership -> validateQuery -> controller. `mergeParams` so
 * `:orgId` from the parent mount is visible to loadMembership.
 */
export const projectsRoutes = Router({ mergeParams: true });

projectsRoutes.use(authenticate, loadMembership);

projectsRoutes.get(
  '/',
  checkPermission(PERMISSIONS.PROJECT.VIEW),
  validateQuery(listProjectsQuerySchema),
  projectsController.listProjects,
);
