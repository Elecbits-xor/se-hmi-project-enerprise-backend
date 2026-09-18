import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { orgInvitesController } from './org-invites.controller.js';
import {
  createOrgInviteSchema,
  listInviteQueueQuerySchema,
  listSentInvitesQuerySchema,
} from './org-invites.schema.js';

/**
 * Vendor-portal partner-invite routes — the mirror of org-invites.routes.ts, driving the
 * SAME controller. Kept as its own file (like assembly.vendor.routes.ts and
 * organizations.vendor.routes.ts) so each tree's surface is readable on its own and the two
 * can diverge later without a conditional appearing in a handler.
 *
 * The paths differ from the customer tree because the direction does: mounting under
 * `/vendor` binds the portal, `loadMembership` resolves the caller's face from it, and the
 * controller maps that face to `invitee_role` — so this side invites CUSTOMERS. Direction is
 * never a body field (see middleware/portal.ts).
 */

/**
 * The customer invites this vendor org has SENT, mounted at
 * /api/v1/vendor/orgs/:orgId/customer-invites.
 *
 *   POST /            invite a customer by email — owner
 *   GET  /            a page of customer invites this org sent — any member
 *   POST /:id/revoke  revoke a pending invite — owner
 *
 * Same role split as the customer tree: any member may read, only an owner may commit the
 * company to a partner or take that commitment back.
 */
export const vendorCustomerInviteRoutes = Router({ mergeParams: true });

vendorCustomerInviteRoutes.use(authenticate, loadMembership);

vendorCustomerInviteRoutes.post(
  '/',
  checkPermission(PERMISSIONS.PARTNER_INVITE.CREATE, { legacyOwnerOnly: true }),
  validateBody(createOrgInviteSchema),
  orgInvitesController.createInvite,
);

vendorCustomerInviteRoutes.get(
  '/',
  checkPermission(PERMISSIONS.PARTNER_INVITE.VIEW),
  validateQuery(listSentInvitesQuerySchema),
  orgInvitesController.listSentInvites,
);

vendorCustomerInviteRoutes.post(
  '/:id/revoke',
  checkPermission(PERMISSIONS.PARTNER_INVITE.REVOKE, { legacyOwnerOnly: true }),
  orgInvitesController.revokeInvite,
);

/**
 * Invites a MEMBER of this org routed here, awaiting one of its owners, mounted at
 * /api/v1/vendor/orgs/:orgId/incoming-invites.
 *
 *   GET  /              the queue — any member
 *   POST /:id/finalize  approve: creates the link, live immediately — owner
 *   POST /:id/decline   refuse: the invite ends as rejected — owner
 *
 * As on the customer tree, the face is NOT inverted here: this org was invited to BE a
 * vendor, so the tree's portal is the invite's own `invitee_role` (the counterparty is the
 * customer it would gain). Owner-only, because finalizing is the company-level decision the
 * member deliberately did not make.
 */
export const vendorIncomingInviteRoutes = Router({ mergeParams: true });

vendorIncomingInviteRoutes.use(authenticate, loadMembership);

vendorIncomingInviteRoutes.get(
  '/',
  checkPermission(PERMISSIONS.INCOMING_INVITE.VIEW),
  validateQuery(listInviteQueueQuerySchema),
  orgInvitesController.listIncoming,
);

vendorIncomingInviteRoutes.post(
  '/:id/finalize',
  checkPermission(PERMISSIONS.INCOMING_INVITE.ACCEPT, { legacyOwnerOnly: true }),
  orgInvitesController.finalizeIncoming,
);

vendorIncomingInviteRoutes.post(
  '/:id/decline',
  checkPermission(PERMISSIONS.INCOMING_INVITE.DECLINE, { legacyOwnerOnly: true }),
  orgInvitesController.declineIncoming,
);
