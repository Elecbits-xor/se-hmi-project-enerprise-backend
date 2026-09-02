import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { chatController } from './chat.controller.js';
import { chatListQuerySchema, sendChatMessageSchema } from './chat.schema.js';

/**
 * The CUSTOMER portal's route for its thread with the PLATFORM — mounted at
 * /api/v1/customer/orgs/:orgId/projects/:projectId/chat/platform/:platformOrgId.
 *
 *   GET  /   a page of the thread's history
 *   POST /   send a message { body?, attachmentKey? }
 *
 * Not to be confused with chat.platform.routes.ts, which is the PLATFORM portal's own tree. Both
 * address the same `platform_customer` thread row — this one is the customer's end of it, that one
 * is staff's. Without this file the relation was one-way: staff could open a thread the customer
 * had no endpoint to read or answer.
 *
 * `:platformOrgId` is in the path because, unlike staff (who get their org from
 * `loadPlatformMembership`), a customer has no platform membership to infer it from and must name
 * it. `loadMembership` proves only that the caller belongs to the org in the path; that the org
 * they NAMED genuinely holds platform access is checked in the service — see
 * `gateCustomerToPlatform`, which 404s indistinguishably from a missing project so this can't be
 * used to probe which orgs are platform orgs.
 *
 * A sibling of the vendor thread route rather than nested under it: `.../chat/:vendorOrgId` is one
 * path segment and `.../chat/platform/:platformOrgId` is two, so the two patterns cannot collide
 * whichever order they mount in.
 *
 * No `requireRole`, matching every other chat route: any member of the org may read and write.
 */
export const customerPlatformChatRoutes = Router({ mergeParams: true });

customerPlatformChatRoutes.use(authenticate, loadMembership);

customerPlatformChatRoutes.get(
  '/',
  validateQuery(chatListQuerySchema),
  chatController.listCustomerWithPlatform,
);
customerPlatformChatRoutes.post(
  '/',
  validateBody(sendChatMessageSchema),
  chatController.sendCustomerToPlatform,
);

/**
 * The VENDOR portal's route for its thread with the PLATFORM — mounted at
 * /api/v1/vendor/orgs/:orgId/projects/:projectId/chat/platform/:platformOrgId.
 *
 * The mirror of the customer router above, and the other end of what staff reach as a
 * `platform_vendor` thread. It lives in this file rather than in chat.vendor.routes.ts because
 * this file is organised by RELATION (a portal's thread with the platform) rather than by portal —
 * and these are two distinct routers with distinct handlers, so it isn't the "one router mounted
 * on two trees" that chat.vendor.routes.ts warns against.
 *
 * One behavioural difference from the customer's: this thread CAN go read-only. It rides on the
 * vendor's relationship with the customer (see `gateVendorToPlatform`), so if the customer removes
 * the vendor, sending 403s here while history stays readable — whereas the customer's own platform
 * thread was never invited and so can never be revoked.
 */
export const vendorPlatformChatRoutes = Router({ mergeParams: true });

vendorPlatformChatRoutes.use(authenticate, loadMembership);

vendorPlatformChatRoutes.get(
  '/',
  validateQuery(chatListQuerySchema),
  chatController.listVendorWithPlatform,
);
vendorPlatformChatRoutes.post(
  '/',
  validateBody(sendChatMessageSchema),
  chatController.sendVendorToPlatform,
);
