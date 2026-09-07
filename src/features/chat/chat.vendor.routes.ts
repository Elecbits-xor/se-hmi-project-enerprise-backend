import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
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
 *
 * The unread badge is exported separately below (`vendorChatUnreadRoutes`), for the same
 * not-project-scoped reason `chat.routes.ts` splits it out.
 */
export const vendorChatRoutes = Router({ mergeParams: true });

vendorChatRoutes.use(authenticate, loadMembership);

vendorChatRoutes.get('/threads', chatController.listThreads);
vendorChatRoutes.get(
  '/threads/:threadId/messages',
  validateQuery(chatListQuerySchema),
  chatController.getMessages,
);
vendorChatRoutes.post('/threads/:threadId/read', chatController.markRead);
vendorChatRoutes.post(
  '/messages',
  validateBody(sendChatMessageSchema),
  chatController.sendAsVendor,
);

/** Mounted at /api/v1/vendor/orgs/:orgId/chat/unread-count — a sibling of the mount above. */
export const vendorChatUnreadRoutes = Router({ mergeParams: true });
vendorChatUnreadRoutes.use(authenticate, loadMembership);
vendorChatUnreadRoutes.get('/unread-count', chatController.unreadCount);
