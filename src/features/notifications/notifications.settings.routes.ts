import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import {
  loadMembership,
  loadPlatformMembership,
  requireOwner,
} from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { notificationSettingsController } from './notifications.settings.controller.js';
import {
  updateOrgNotificationSettingsSchema,
  updatePlatformNotificationSettingsSchema,
} from './notifications.settings.schema.js';

/**
 * Org notification settings — mounted at
 * /api/v1/{customer|vendor}/orgs/:orgId/notification-settings.
 *
 *   GET   /   -> 200 { inApp, email }   any member: the org face's whole-system switch
 *   PATCH /   { inApp?, email? }        owner only
 *
 * One router for both trees: the switch belongs to the face the caller's membership is on, so an
 * org's customer and vendor sides are switched separately. `mergeParams` so `:orgId` reaches
 * loadMembership.
 */
export const notificationSettingsRoutes = Router({ mergeParams: true });

notificationSettingsRoutes.use(authenticate, loadMembership);

notificationSettingsRoutes.get('/', notificationSettingsController.getForOrg);
notificationSettingsRoutes.patch(
  '/',
  requireOwner,
  validateBody(updateOrgNotificationSettingsSchema),
  notificationSettingsController.updateForOrg,
);

/**
 * Platform notification settings — mounted at /api/v1/platform/notification-settings.
 *
 *   GET   /   -> 200 PlatformNotificationSettings   platform staff
 *   PATCH /   { settings: [{ portalType, category, eventType, inApp, email }] }   platform owner
 *
 * Only the platform switches categories and single events, per recipient portal; no org can turn
 * one back on.
 */
export const platformNotificationSettingsRoutes = Router();

platformNotificationSettingsRoutes.use(authenticate, loadPlatformMembership);

platformNotificationSettingsRoutes.get(
  '/',
  notificationSettingsController.getForPlatform,
);
platformNotificationSettingsRoutes.patch(
  '/',
  requireOwner,
  validateBody(updatePlatformNotificationSettingsSchema),
  notificationSettingsController.updateForPlatform,
);
