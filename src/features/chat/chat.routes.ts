import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { chatController } from './chat.controller.js';
import { chatListQuerySchema, sendChatMessageSchema } from './chat.schema.js';

/**
 * Chat routes for the CUSTOMER portal — mounted at
 * /api/v1/customer/orgs/:orgId/projects/:projectId/chat.
 *
 *   GET  /threads                 every conversation on this project + an unread count on each
 *   GET  /threads/:threadId/messages   one conversation's history
 *   POST /threads/:threadId/read       advance MY read cursor on that conversation
 *   POST /messages                     send — { type, counterpartyOrgId?, body?, attachmentKey? };
 *                                       creates the thread automatically if it's the first message
 *
 * The unread BADGE is deliberately NOT here — it's a 5th endpoint, exported separately below as
 * `customerChatUnreadRoutes`, because it has no `:projectId` at all (a chat bubble has to render
 * on any page, before any project is open) and so cannot be nested under this router's
 * `/projects/:projectId/chat` mount. See `src/routes/customer/index.ts` for its sibling mount.
 *
 * The counterparty lives in the SEND body now, not the URL — `type` is 'vendor' or 'platform' on
 * this tree, and `counterpartyOrgId` names which one (a project can have several invited
 * vendors). The three other endpoints don't need it at all: they're addressed by `:threadId`,
 * which the client already has from a prior `GET /threads`.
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

customerChatRoutes.get('/threads', chatController.listThreads);
customerChatRoutes.get(
  '/threads/:threadId/messages',
  validateQuery(chatListQuerySchema),
  chatController.getMessages,
);
customerChatRoutes.post('/threads/:threadId/read', chatController.markRead);
customerChatRoutes.post(
  '/messages',
  validateBody(sendChatMessageSchema),
  chatController.sendAsCustomer,
);

/**
 * The customer portal's unread badge — mounted at /api/v1/customer/orgs/:orgId/chat/unread-count,
 * a SIBLING of the project-scoped mount above, not nested under it. See the class comment on
 * `customerChatRoutes` for why it has to stand apart.
 */
export const customerChatUnreadRoutes = Router({ mergeParams: true });
customerChatUnreadRoutes.use(authenticate, loadMembership);
customerChatUnreadRoutes.get('/unread-count', chatController.unreadCount);
