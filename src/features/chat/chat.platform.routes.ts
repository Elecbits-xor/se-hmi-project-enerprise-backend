import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, loadTargetOrg } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { chatController } from './chat.controller.js';
import { chatListQuerySchema, sendChatMessageSchema } from './chat.schema.js';

/**
 * Chat routes for the PLATFORM portal (XOR staff) — mounted at
 * /api/v1/platform/organizations/:orgId/projects/:projectId/chat.
 *
 *   GET  /   a page of the thread's history (+ whether it can still be written to)
 *   POST /   send a message { body } — text only, see below
 *
 * `:orgId` names whichever org staff are talking about the project WITH — the project's owner, or
 * one of the vendors it was shared with. Both are reached through this same path; the service
 * (`resolvePlatformContext`) tells them apart by trying ownership first, then the RFQ share, and
 * dispatches to the matching `thread_kind` (`platform_customer` / `platform_vendor`). An `:orgId`
 * that is neither 404s exactly like a project that doesn't exist.
 *
 * The god-mode counterpart of the customer and vendor files: same controller and service, but
 * access is by platform membership (`loadPlatformMembership, loadTargetOrg`, as
 * upload.platform.routes.ts does) rather than membership of the org in the path — staff are never
 * members of a customer's or vendor's org.
 *
 * No `requireRole`, matching the other two chat trees: any staff member with platform access may
 * read and write.
 *
 * Attachments are refused (400) on this tree: `documents` has no 'platform' face to store one
 * under. Staff can still READ a counterparty's attachments regardless of which side sent them.
 */
export const platformChatRoutes = Router({ mergeParams: true });

platformChatRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformChatRoutes.get(
  '/',
  validateQuery(chatListQuerySchema),
  chatController.listForPlatform,
);
platformChatRoutes.post(
  '/',
  validateBody(sendChatMessageSchema),
  chatController.sendAsPlatform,
);
