import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { projectScheduleController } from './project-schedule.controller.js';

/**
 * Project schedule routes for the CUSTOMER portal (docs/47) — mounted at
 * /api/v1/customer/orgs/:orgId/projects/:projectId/schedule. Read-only: the vendors set their
 * schedules on their own portal (project-schedule.vendor.routes.ts).
 *
 *   GET /    every vendor's schedule on this project
 *
 * **Mounted BEFORE `/projects`** in the customer composition root, for the same reason as project
 * references: `use('/projects', …)` matches on prefix, so the other order runs `authenticate` and
 * `loadMembership` twice per call.
 *
 * `mergeParams` because `:orgId` and `:projectId` both live on the mount path.
 */
export const projectScheduleRoutes = Router({ mergeParams: true });

projectScheduleRoutes.use(authenticate, loadMembership);

projectScheduleRoutes.get(
  '/',
  checkPermission(PERMISSIONS.PROJECT_SCHEDULE.VIEW),
  projectScheduleController.get,
);
