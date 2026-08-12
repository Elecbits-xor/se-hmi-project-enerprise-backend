import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, loadTargetOrg } from '../../middleware/authorize.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { projectsController } from './projects.controller.js';
import { listProjectsQuerySchema } from './projects.schema.js';

/**
 * Projects routes for the PLATFORM portal — mounted at
 * /api/v1/platform/organizations/:orgId/projects.
 *
 *   GET /             list ANY org's projects across all kinds (org named in the path)
 *   GET /:projectId   one project's full, kind-tagged detail (any kind)
 *
 * The god-mode counterpart of the customer projects endpoints: same controller/service, but
 * access is by platform membership (loadPlatformMembership), not by membership of the target
 * org — so platform staff can inspect any org's projects. `mergeParams` so the `:orgId` from
 * the platform mount reaches the controller.
 */
export const platformProjectsRoutes = Router({ mergeParams: true });

platformProjectsRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformProjectsRoutes.get(
  '/',
  validateQuery(listProjectsQuerySchema),
  projectsController.listOrgProjects,
);

platformProjectsRoutes.get('/:projectId', projectsController.getOrgProject);
