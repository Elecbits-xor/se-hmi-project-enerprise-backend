import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, loadTargetOrg } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { chatController } from './chat.controller.js';
import { chatListQuerySchema, sendChatMessageSchema } from './chat.schema.js';

/**
 * Chat routes for the PLATFORM portal (XOR staff) — mounted at
 * /api/v1/platform/organizations/:orgId/projects/:projectId/chat, the same shape every other
 * per-org platform route uses (`/organizations/:orgId/projects`, `/organizations/:orgId/uploads`,
 * …): `:orgId` names the project's OWNER, proven by `loadTargetOrg`, not a counterparty a caller
 * gets to choose.
 *
 *   GET  /threads                every conversation on this project — BOTH the one
 *                                 `platform_customer` thread and every `platform_vendor` thread,
 *                                 since staff are party to all of them (a customer_vendor thread
 *                                 between the owner and some vendor is NOT included — staff
 *                                 aren't part of that conversation, and this must not leak it)
 *   GET  /threads/:threadId/messages
 *   POST /threads/:threadId/read
 *   POST /messages   — { type, counterpartyOrgId?, body?, attachmentKey? }. `type: 'customer'`
 *                       needs no `counterpartyOrgId` (it's `:orgId` itself — already proven to
 *                       own this project). `type: 'vendor'` requires one (several vendors are
 *                       possible on one project). Attachments are always rejected — see the TODO
 *                       in chat.service.ts's `sendAsPlatform`.
 *
 * Every handler resolves its own `ChatSide` from `req.membership.orgId` (the acting staff
 * member's OWN org, from their platform membership) — never from `:orgId`, which is the
 * counterparty, not the side. See chat.controller.ts's platform handlers.
 *
 * No `requireRole`, matching the other two chat trees: any staff member with platform access may
 * read and write.
 */
export const platformChatRoutes = Router({ mergeParams: true });

platformChatRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformChatRoutes.get('/threads', chatController.listThreadsAsPlatform);
platformChatRoutes.get(
  '/threads/:threadId/messages',
  validateQuery(chatListQuerySchema),
  chatController.getMessagesAsPlatform,
);
platformChatRoutes.post('/threads/:threadId/read', chatController.markReadAsPlatform);
platformChatRoutes.post(
  '/messages',
  validateBody(sendChatMessageSchema),
  chatController.sendAsPlatform,
);

/**
 * The platform's unread badge — mounted at /api/v1/platform/organizations/chat/unread-count,
 * with NO `:orgId`: staff want "everything waiting on me across every org", so this is
 * deliberately cross-org, the one endpoint in this feature that is. `loadTargetOrg` doesn't run
 * here — there is no target to prove, only the caller's own platform access.
 */
export const platformChatUnreadRoutes = Router();
platformChatUnreadRoutes.use(authenticate, loadPlatformMembership);
platformChatUnreadRoutes.get('/unread-count', chatController.unreadCountAsPlatform);
