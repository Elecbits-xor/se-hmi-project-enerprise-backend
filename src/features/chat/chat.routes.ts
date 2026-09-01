import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { chatController } from './chat.controller.js';
import { chatListQuerySchema, sendChatMessageSchema } from './chat.schema.js';

/**
 * Chat routes for the CUSTOMER portal — mounted at
 * /api/v1/customer/orgs/:orgId/projects/:projectId/chat/:vendorOrgId.
 *
 *   GET  /   a page of the thread's history (+ whether it can still be written to)
 *   POST /   send a message { body?, attachmentKey? }
 *
 * `:vendorOrgId` is in the path because a project shared with several vendors has a separate,
 * private thread with each — the id names which one, exactly as `:projectId` names the subject.
 *
 * No `requireRole`: any member of the org may read and write, matching how any member can create
 * a project or add a quote. Owner-only gating is for the org's formal commitments (sharing an
 * RFQ, issuing a PO), not for talking to a counterparty.
 *
 * `loadMembership` proves only that the caller belongs to the org in the path. Whether that org
 * may see THIS thread — and whether the relationship behind it is still live — is settled in the
 * service (see chat.service.ts), the same split po-pi uses.
 */
export const customerChatRoutes = Router({ mergeParams: true });

customerChatRoutes.use(authenticate, loadMembership);

customerChatRoutes.get(
  '/',
  validateQuery(chatListQuerySchema),
  chatController.listForCustomer,
);
customerChatRoutes.post(
  '/',
  validateBody(sendChatMessageSchema),
  chatController.sendAsCustomer,
);
