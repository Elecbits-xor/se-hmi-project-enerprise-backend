import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { chatController } from './chat.controller.js';
import { chatListQuerySchema, sendCustomerChatMessageSchema } from './chat.schema.js';

/**
 * Chat routes for the CUSTOMER portal — mounted at
 * /api/v1/customer/orgs/:orgId/projects/:projectId/chat.
 *
 *   GET  /threads                 every conversation on this project + an unread count on each
 *   GET  /threads/:threadId/messages   one conversation's history
 *   POST /threads/:threadId/read       advance MY read cursor on that conversation
 *   POST /messages                     send — { type, counterpartyOrgId?, body?, attachmentKey? };
 *                                       creates the thread automatically if it's the first message
 *   GET  /unread-count                 the badge for THIS project — conversations with something
 *                                       unread, not messages (see chat.schema.ts)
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
 * No `requireOwner`: any member of the org may read and write, matching how any member can create
 * a project or add a quote. Owner-only gating is for the org's formal commitments (sharing an
 * RFQ, issuing a PO), not for talking to a counterparty.
 */
export const customerChatRoutes = Router({ mergeParams: true });

customerChatRoutes.use(authenticate, loadMembership);

customerChatRoutes.get(
  '/threads',
  checkPermission(PERMISSIONS.CHAT.VIEW),
  chatController.listThreads,
);
customerChatRoutes.get(
  '/threads/:threadId/messages',
  checkPermission(PERMISSIONS.CHAT.VIEW),
  validateQuery(chatListQuerySchema),
  chatController.getMessages,
);
customerChatRoutes.post(
  '/threads/:threadId/read',
  checkPermission(PERMISSIONS.CHAT.VIEW),
  chatController.markRead,
);
customerChatRoutes.post(
  '/messages',
  checkPermission(PERMISSIONS.CHAT.SEND),
  validateBody(sendCustomerChatMessageSchema),
  chatController.sendAsCustomer,
);
customerChatRoutes.get(
  '/unread-count',
  checkPermission(PERMISSIONS.CHAT.VIEW),
  chatController.unreadCount,
);
