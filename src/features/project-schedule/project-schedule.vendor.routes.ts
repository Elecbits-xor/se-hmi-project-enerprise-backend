import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { vendorProjectScheduleController } from './project-schedule.controller.js';
import {
  createScheduleItemSchema,
  updateScheduleItemSchema,
} from './project-schedule.schema.js';

/**
 * Project schedule routes for the VENDOR portal (docs/47) — mounted at
 * /api/v1/vendor/orgs/:orgId/projects/:projectId/schedule. The vendor's own schedule only; the
 * service gates every call on the RFQ share, so only a project actually given to this vendor is
 * reachable.
 *
 *   GET    /                 its schedule on this project
 *   POST   /items            add a stage
 *   PATCH  /items/:itemId    edit a stage
 *   DELETE /items/:itemId    delete a stage
 *
 * `mergeParams` because `:orgId` and `:projectId` both live on the mount path.
 */
export const vendorProjectScheduleRoutes = Router({ mergeParams: true });

vendorProjectScheduleRoutes.use(authenticate, loadMembership);

vendorProjectScheduleRoutes.get(
  '/',
  checkPermission(PERMISSIONS.PROJECT_SCHEDULE.VIEW),
  vendorProjectScheduleController.get,
);

vendorProjectScheduleRoutes.post(
  '/items',
  checkPermission(PERMISSIONS.PROJECT_SCHEDULE.CREATE),
  validateBody(createScheduleItemSchema),
  vendorProjectScheduleController.addItem,
);

vendorProjectScheduleRoutes.patch(
  '/items/:itemId',
  checkPermission(PERMISSIONS.PROJECT_SCHEDULE.UPDATE),
  validateBody(updateScheduleItemSchema),
  vendorProjectScheduleController.updateItem,
);

vendorProjectScheduleRoutes.delete(
  '/items/:itemId',
  checkPermission(PERMISSIONS.PROJECT_SCHEDULE.DELETE),
  vendorProjectScheduleController.removeItem,
);
