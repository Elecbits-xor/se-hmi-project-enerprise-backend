import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { projectReferenceController } from './project-references.controller.js';
import { createProjectReferenceSchema } from './project-references.schema.js';

/**
 * Project reference routes (mounted at
 * /api/v1/customer/orgs/:orgId/projects/:projectId/references).
 *
 *   GET    /                 every project linked to this one, from both ends
 *   POST   /                 link this project to another the caller owns
 *   DELETE /:referenceId     remove a link this org made
 *
 * **Mounted BEFORE `/projects`** in the customer composition root. `use('/projects', …)` matches
 * on PREFIX, so with the other order a references request enters `projectsRoutes` first, runs
 * its router-level `authenticate` + `loadMembership`, matches nothing there, falls through, and
 * runs both again here — two membership lookups per call. `customerChatRoutes` is mounted ahead
 * of `/projects` for exactly this reason.
 *
 * `mergeParams` because `:orgId` and `:projectId` both live on the mount path.
 *
 * ── Permissions ──
 *
 * The three gates below were **generated, not typed**: the routes were written ungated and
 * `npm run sync:permissions` derived `project-reference:{view,create,delete}` from them, filed
 * them in the seed under Standard Access, and inserted these calls.
 *
 * That route matters for more than convenience. A hand-written key is granted to nobody until
 * every existing role is re-granted by hand, so the endpoint 403s for all current members; the
 * sync files it under Standard Access on the reasoning that an ungated route was open to every
 * member, so they keep exactly what they had. Change a path here and re-run it rather than
 * editing the seed by hand.
 */
export const projectReferenceRoutes = Router({ mergeParams: true });

projectReferenceRoutes.use(authenticate, loadMembership);

projectReferenceRoutes.get(
  '/',
  checkPermission(PERMISSIONS.PROJECT_REFERENCE.VIEW),
  projectReferenceController.list,
);

projectReferenceRoutes.post(
  '/',
  checkPermission(PERMISSIONS.PROJECT_REFERENCE.CREATE),
  validateBody(createProjectReferenceSchema),
  projectReferenceController.create,
);

projectReferenceRoutes.delete(
  '/:referenceId',
  checkPermission(PERMISSIONS.PROJECT_REFERENCE.DELETE),
  projectReferenceController.remove,
);
