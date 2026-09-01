import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { chatController } from './chat.controller.js';
import { chatListQuerySchema, sendChatMessageSchema } from './chat.schema.js';

/**
 * Chat routes for the VENDOR portal — mounted at
 * /api/v1/vendor/orgs/:orgId/projects/:projectId/chat. The mirror of chat.routes.ts, driving the
 * same controller:
 *
 *   GET  /   a page of the thread's history (+ whether it can still be written to)
 *   POST /   send a message { body?, attachmentKey? }
 *
 * No `:vendorOrgId` here, unlike the customer tree: the vendor side of the thread is always the
 * caller's own org, taken from the membership the tree resolved. There is nothing to name.
 *
 * Its own file rather than the customer router mounted twice, for the same reason the uploads
 * feature splits: the tree a router is mounted under decides which side of the conversation the
 * caller is, and the file that declares the mount is where that belongs.
 *
 * The project belongs to someone else here, so access is the RFQ share: the service 404s when
 * this vendor was never given the project (never confirming it exists), and 403s a send once the
 * relationship is gone — while still serving the history, which severance does not erase.
 */
export const vendorChatRoutes = Router({ mergeParams: true });

vendorChatRoutes.use(authenticate, loadMembership);

vendorChatRoutes.get(
  '/',
  validateQuery(chatListQuerySchema),
  chatController.listForVendor,
);
vendorChatRoutes.post(
  '/',
  validateBody(sendChatMessageSchema),
  chatController.sendAsVendor,
);
