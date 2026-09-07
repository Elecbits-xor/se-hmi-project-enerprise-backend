import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { chatController } from './chat.controller.js';
import { chatListQuerySchema, sendChatMessageSchema } from './chat.schema.js';

/**
 * Chat routes for the VENDOR portal — one router, mounted once at
 * /api/v1/vendor/orgs/:orgId. The mirror of `chat.routes.ts`: identical shape, sharing the same
 * `chatController` handlers for everything but sending.
 *
 *   GET  /projects/:projectId/chat/threads
 *   GET  /projects/:projectId/chat/threads/:threadId/messages
 *   POST /projects/:projectId/chat/threads/:threadId/read
 *   POST /projects/:projectId/chat/messages   — { type, counterpartyOrgId?, body?,
 *                       attachmentKey? }; `type` is 'customer' or 'platform' here.
 *                       `counterpartyOrgId` is never needed for 'customer' — a project has
 *                       exactly one owner, resolved via the RFQ share — but IS required for
 *                       'platform', same as the customer tree.
 *   GET  /chat/unread-count   the badge — see `chat.routes.ts` for why it's not project-scoped.
 */
export const vendorChatRoutes = Router({ mergeParams: true });

vendorChatRoutes.use(authenticate, loadMembership);

vendorChatRoutes.get('/projects/:projectId/chat/threads', chatController.listThreads);
vendorChatRoutes.get(
  '/projects/:projectId/chat/threads/:threadId/messages',
  validateQuery(chatListQuerySchema),
  chatController.getMessages,
);
vendorChatRoutes.post(
  '/projects/:projectId/chat/threads/:threadId/read',
  chatController.markRead,
);
vendorChatRoutes.post(
  '/projects/:projectId/chat/messages',
  validateBody(sendChatMessageSchema),
  chatController.sendAsVendor,
);
vendorChatRoutes.get('/chat/unread-count', chatController.unreadCount);
