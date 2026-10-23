import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { inboxController } from './notifications.inbox.controller.js';
import { inboxListQuerySchema, markReadSchema } from './notifications.inbox.schema.js';

/**
 * Notification inbox routes — mounted at /api/v1/{customer|vendor}/orgs/:orgId/notifications.
 *
 *   GET  /               ?unread&limit&offset -> 200 NotificationList (newest first)
 *   GET  /unread-count                         -> 200 { unreadCount }  (polled by the bell)
 *   POST /read           { ids }               -> 200 { updated, unreadCount }
 *   POST /read-all                             -> 200 { updated, unreadCount }
 *
 * No permission gate: every member has an inbox, and it holds only their own notifications.
 * Safe on the vendor tree because rows are keyed by membership, which is per face — a member's
 * customer and vendor inboxes never mix. `mergeParams` so `:orgId` reaches loadMembership.
 */
export const notificationInboxRoutes = Router({ mergeParams: true });

notificationInboxRoutes.use(authenticate, loadMembership);

notificationInboxRoutes.get(
  '/',
  validateQuery(inboxListQuerySchema),
  inboxController.list,
);
notificationInboxRoutes.get('/unread-count', inboxController.unreadCount);
notificationInboxRoutes.post(
  '/read',
  validateBody(markReadSchema),
  inboxController.markRead,
);
notificationInboxRoutes.post('/read-all', inboxController.markAllRead);
