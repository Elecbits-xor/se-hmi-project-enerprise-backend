import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { boxbuildIntakeController } from './boxbuild.intake.controller.js';
import { intakeProjectListQuerySchema } from './boxbuild.intake.schema.js';
import {
  createRequirementQueriesSchema,
  requirementQueryPatchSchema,
} from './boxbuild.queries.schema.js';

/**
 * Elecbits' requirement intake — mounted at /api/v1/vendor/orgs/:orgId/boxbuild/intake.
 *
 *   GET    /projects                                   every linked customer's box builds
 *   GET    /projects/:projectId                        project, sections, progress, files, queries
 *   GET    /projects/:projectId/files/:documentId      one customer file, presigned download
 *   POST   /projects/:projectId/queries                raise gap questions (1..50)
 *   PATCH  /projects/:projectId/queries/:queryId       edit / resolve / reopen / withdraw
 *   DELETE /projects/:projectId/queries/:queryId       delete a question
 *
 * Its own router rather than more paths on the vendor box build router, because its gate is
 * not that router's. Those routes reach a project through the RFQ share, which Elecbits only
 * holds after submit; these reach a DRAFT, and are allowed only to the Elecbits org itself and
 * only for a customer with an active link to it (the service enforces both — 403
 * BOXBUILD_INTAKE_FORBIDDEN for any other org, 404 for any other customer's project).
 *
 * `:orgId` is the caller's OWN vendor org, as on every vendor route: `loadMembership` (portal
 * bound to 'vendor' by the tree) proves the membership. Reviewing is the review keys' work —
 * reading on `boxbuild-review:view`, every write on `boxbuild-review:request-changes`, the key
 * a vendor already needs to ask a customer for a change. `mergeParams` so the params reach the
 * controller.
 */
export const vendorBoxbuildIntakeRoutes = Router({ mergeParams: true });

vendorBoxbuildIntakeRoutes.use(authenticate, loadMembership);

vendorBoxbuildIntakeRoutes.get(
  '/projects',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.VIEW),
  validateQuery(intakeProjectListQuerySchema),
  boxbuildIntakeController.listProjects,
);

vendorBoxbuildIntakeRoutes.get(
  '/projects/:projectId',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.VIEW),
  boxbuildIntakeController.getProject,
);

vendorBoxbuildIntakeRoutes.get(
  '/projects/:projectId/files/:documentId',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.VIEW),
  boxbuildIntakeController.getProjectFile,
);

vendorBoxbuildIntakeRoutes.post(
  '/projects/:projectId/queries',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.REQUEST_CHANGES),
  validateBody(createRequirementQueriesSchema),
  boxbuildIntakeController.createQueries,
);

vendorBoxbuildIntakeRoutes.patch(
  '/projects/:projectId/queries/:queryId',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.REQUEST_CHANGES),
  validateBody(requirementQueryPatchSchema),
  boxbuildIntakeController.patchQuery,
);

vendorBoxbuildIntakeRoutes.delete(
  '/projects/:projectId/queries/:queryId',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.REQUEST_CHANGES),
  boxbuildIntakeController.deleteQuery,
);
