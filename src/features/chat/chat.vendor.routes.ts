import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { chatController } from './chat.controller.js';
import { chatListQuerySchema, sendChatMessageSchema } from './chat.schema.js';

/**
 * Chat routes for the VENDOR portal — mounted at
 * /api/v1/vendor/orgs/:orgId/projects/:projectId/chat. The mirror of `chat.routes.ts`: identical
 * shape, sharing the same `chatController` handlers for everything but sending.
 *
 *   GET  /threads
 *   GET  /threads/:threadId/messages
 *   POST /threads/:threadId/read
 *   POST /messages   — { type, counterpartyOrgId?, body?, attachmentKey? }; `type` is 'customer'
 *                       or 'platform' here. `counterpartyOrgId` is never needed for 'customer' —
 *                       a project has exactly one owner, resolved via the RFQ share — but IS
 *                       required for 'platform', same as the customer tree.
 *   GET  /unread-count   the badge for THIS project — see chat.routes.ts.
 */
export const vendorChatRoutes = Router({ mergeParams: true });

vendorChatRoutes.use(authenticate, loadMembership);

vendorChatRoutes.get(
  '/threads',
  checkPermission(PERMISSIONS.CHAT.VIEW),
  chatController.listThreads,
);
vendorChatRoutes.get(
  '/threads/:threadId/messages',
  checkPermission(PERMISSIONS.CHAT.VIEW),
  validateQuery(chatListQuerySchema),
  chatController.getMessages,
);
vendorChatRoutes.post(
  '/threads/:threadId/read',
  checkPermission(PERMISSIONS.CHAT.VIEW),
  chatController.markRead,
);
vendorChatRoutes.post(
  '/messages',
  checkPermission(PERMISSIONS.CHAT.SEND),
  validateBody(sendChatMessageSchema),
  chatController.sendAsVendor,
);
vendorChatRoutes.get(
  '/unread-count',
  checkPermission(PERMISSIONS.CHAT.VIEW),
  chatController.unreadCount,
);
