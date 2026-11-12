import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, requireOwner } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { recipientPoliciesController } from './notifications.recipient-policies.controller.js';
import { updateRecipientPoliciesSchema } from './notifications.recipient-policies.schema.js';

/**
 * Platform recipient policies — mounted at /api/v1/platform/notification-recipient-policies.
 *
 *   GET   /   -> 200 NotificationRecipientPolicies   platform staff
 *   PATCH /   { policies: [{ eventType, inApp?, email? }] }   platform owner
 *
 * Only the platform chooses who receives each notification, from the strategies the code offers for
 * it; orgs never do.
 */
export const platformRecipientPoliciesRoutes = Router();

platformRecipientPoliciesRoutes.use(authenticate, loadPlatformMembership);

platformRecipientPoliciesRoutes.get('/', recipientPoliciesController.get);
platformRecipientPoliciesRoutes.patch(
  '/',
  requireOwner,
  validateBody(updateRecipientPoliciesSchema),
  recipientPoliciesController.update,
);
