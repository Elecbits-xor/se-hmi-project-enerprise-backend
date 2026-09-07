import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, loadTargetOrg } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { chatController } from './chat.controller.js';
import { chatListQuerySchema, sendChatMessageSchema } from './chat.schema.js';

/**
 * Chat routes for the PLATFORM portal (XOR staff) — one router, mounted once at the platform
 * tree's root (see `src/routes/platform/index.ts`), with full absolute paths below rather than
 * a path prefix on the mount: the badge route has no `:orgId` at all, so it can't share a
 * `/organizations/:orgId/...` mount with the other four the way the customer/vendor routers
 * share `/orgs/:orgId`.
 *
 *   GET  /organizations/:orgId/projects/:projectId/chat/threads
 *          every conversation on this project — BOTH the one `platform_customer` thread and
 *          every `platform_vendor` thread, since staff are party to all of them (a
 *          customer_vendor thread between the owner and some vendor is NOT included — staff
 *          aren't part of that conversation, and this must not leak it)
 *   GET  /organizations/:orgId/projects/:projectId/chat/threads/:threadId/messages
 *   POST /organizations/:orgId/projects/:projectId/chat/threads/:threadId/read
 *   POST /organizations/:orgId/projects/:projectId/chat/messages
 *          { type, counterpartyOrgId?, body?, attachmentKey? }. `type: 'customer'` needs no
 *          `counterpartyOrgId` (it's `:orgId` itself — already proven to own this project).
 *          `type: 'vendor'` requires one (several vendors are possible on one project).
 *          Attachments are always rejected — see the TODO in chat.service.ts's `sendAsPlatform`.
 *   GET  /organizations/chat/unread-count
 *          cross-org (no `:orgId`): staff want "everything waiting on me across every org", the
 *          one endpoint in this feature that is. `loadTargetOrg` does NOT run on this route —
 *          there is no target org in the path to prove, only the caller's own platform access,
 *          which the shared `loadPlatformMembership` above already establishes for the whole
 *          router.
 *
 * Every handler resolves its own `ChatSide` from `req.membership.orgId` (the acting staff
 * member's OWN org, from their platform membership) — never from `:orgId`, which is the
 * counterparty, not the side. See chat.controller.ts's platform handlers.
 *
 * No `requireRole`, matching the other two chat trees: any staff member with platform access may
 * read and write.
 */
export const platformChatRoutes = Router();

platformChatRoutes.use(authenticate, loadPlatformMembership);

platformChatRoutes.get(
  '/organizations/:orgId/projects/:projectId/chat/threads',
  loadTargetOrg,
  chatController.listThreadsAsPlatform,
);
platformChatRoutes.get(
  '/organizations/:orgId/projects/:projectId/chat/threads/:threadId/messages',
  loadTargetOrg,
  validateQuery(chatListQuerySchema),
  chatController.getMessagesAsPlatform,
);
platformChatRoutes.post(
  '/organizations/:orgId/projects/:projectId/chat/threads/:threadId/read',
  loadTargetOrg,
  chatController.markReadAsPlatform,
);
platformChatRoutes.post(
  '/organizations/:orgId/projects/:projectId/chat/messages',
  loadTargetOrg,
  validateBody(sendChatMessageSchema),
  chatController.sendAsPlatform,
);
platformChatRoutes.get(
  '/organizations/chat/unread-count',
  chatController.unreadCountAsPlatform,
);
