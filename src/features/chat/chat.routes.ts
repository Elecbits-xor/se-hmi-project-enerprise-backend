import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { chatController } from './chat.controller.js';
import { chatListQuerySchema, sendChatMessageSchema } from './chat.schema.js';

/**
 * Chat routes for the CUSTOMER portal — one router, mounted once at
 * /api/v1/customer/orgs/:orgId (see `src/routes/customer/index.ts`).
 *
 *   GET  /projects/:projectId/chat/threads                 every conversation on that project
 *                                                            + an unread count on each
 *   GET  /projects/:projectId/chat/threads/:threadId/messages   one conversation's history
 *   POST /projects/:projectId/chat/threads/:threadId/read       advance MY read cursor on it
 *   POST /projects/:projectId/chat/messages    send — { type, counterpartyOrgId?, body?,
 *                                               attachmentKey? }; creates the thread on the
 *                                               first message
 *   GET  /chat/unread-count                    the badge — NOT nested under `/projects/:projectId`
 *                                               because it has no project at all (a chat bubble
 *                                               has to render before any project is open); it's
 *                                               a route on this same router rather than a project
 *                                               id it doesn't have, not a reason for a second router
 *
 * The counterparty lives in the SEND body now, not the URL — `type` is 'vendor' or 'platform' on
 * this tree, and `counterpartyOrgId` names which one (a project can have several invited
 * vendors). The other endpoints don't need it: they're addressed by `:threadId`, which the
 * client already has from a prior `GET /threads`.
 *
 * `getMessages`/`markRead`/`listThreads`/`unreadCount` are the SAME functions the vendor and
 * platform routers call — the handler derives which org/face it's scoped to from the request
 * (`req.portalType` + the caller's own membership), not from which file mounted it. Only sending
 * genuinely differs per portal, since inferring which relation a NEW message belongs to is
 * inherently different per tree (see chat.service.ts's per-portal `sendAs*`).
 *
 * No `requireRole`: any member of the org may read and write, matching how any member can create
 * a project or add a quote. Owner-only gating is for the org's formal commitments (sharing an
 * RFQ, issuing a PO), not for talking to a counterparty.
 */
export const customerChatRoutes = Router({ mergeParams: true });

customerChatRoutes.use(authenticate, loadMembership);

customerChatRoutes.get('/projects/:projectId/chat/threads', chatController.listThreads);
customerChatRoutes.get(
  '/projects/:projectId/chat/threads/:threadId/messages',
  validateQuery(chatListQuerySchema),
  chatController.getMessages,
);
customerChatRoutes.post(
  '/projects/:projectId/chat/threads/:threadId/read',
  chatController.markRead,
);
customerChatRoutes.post(
  '/projects/:projectId/chat/messages',
  validateBody(sendChatMessageSchema),
  chatController.sendAsCustomer,
);
customerChatRoutes.get('/chat/unread-count', chatController.unreadCount);
