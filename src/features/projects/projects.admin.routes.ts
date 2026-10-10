import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import {
  loadAdminOrgAccess,
  loadAdminSourcingAccess,
} from '../../middleware/authorize.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { projectsController } from './projects.controller.js';
import { listAdminProjectsQuerySchema } from './projects.schema.js';

/**
 * Projects for the ADMIN portal — mounted at /api/v1/admin/orgs/:orgId/projects.
 *
 *   GET /              everything this org has a stake in: what it owns, and what was shared
 *                      with it for quoting, in ONE page (filter ?source, ?type, ?search, paged)
 *   GET /:projectId    one of them, kind-tagged, wrapped in which side this org is on
 *
 * The admin console's only project endpoint, and deliberately not a call to the customer and
 * vendor trees. Those answer for one side each — `projects.org_id` there, `rfq_recipients`
 * here — so a console that asked both would need a seat on both faces to show a complete list,
 * and could not page the union honestly. This asks once, with the union in the WHERE clause.
 *
 * `loadAdminOrgAccess` gates the list: the org has the console switched on, and the caller
 * belongs to it on ANY face. Not `loadMembership`, which resolves by portal — admin is not a face.
 *
 * The detail read takes `loadAdminSourcingAccess` instead, so an admin can open a project they
 * just created for another org through the sourcing wizard. It is one project by id, read only;
 * the list — another tenant's whole book — stays behind the membership gate.
 *
 * `mergeParams` so the `:orgId` from the admin mount reaches the controller.
 */
export const adminProjectsRoutes = Router({ mergeParams: true });

adminProjectsRoutes.get(
  '/',
  authenticate,
  loadAdminOrgAccess,
  validateQuery(listAdminProjectsQuerySchema),
  projectsController.listAdminProjects,
);

adminProjectsRoutes.get(
  '/:projectId',
  authenticate,
  loadAdminSourcingAccess,
  projectsController.getAdminProject,
);
