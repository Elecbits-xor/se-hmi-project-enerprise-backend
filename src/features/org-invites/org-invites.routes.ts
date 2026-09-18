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
 * Customer-portal partner-invite routes. The vendor mirror is in
 * org-invites.vendor.routes.ts and the invitee's own side in
 * org-invites.neutral.routes.ts; all three drive the SAME controller.
 *
 * Nothing here tells the handler which direction it is working in — the tree does. Mounting
 * under `/customer` binds the portal, `loadMembership` resolves the caller's face from it,
 * and the controller maps that face to `invitee_role`. So a route table entry, not a body
 * field or a branch in a handler, is what makes this side invite VENDORS (see
 * middleware/portal.ts).
 */

/**
 * The vendor invites this customer org has SENT, mounted at
 * /api/v1/customer/orgs/:orgId/vendor-invites.
 *
 *   POST /            invite a vendor by email — owner
 *   GET  /            a page of vendor invites this org sent — any member
 *   POST /:id/revoke  revoke a pending invite — owner
 *
 * Reading is open to any member; creating and revoking commit the whole company to a partner,
 * so they're owner-only. Revoke is a POST (a status change, not a hard delete), mirroring the
 * member-invitations revoke route.
 */
export const customerVendorInviteRoutes = Router({ mergeParams: true });

customerVendorInviteRoutes.use(authenticate, loadMembership);

customerVendorInviteRoutes.post(
  '/',
  checkPermission(PERMISSIONS.PARTNER_INVITE.CREATE, { legacyOwnerOnly: true }),
  validateBody(createOrgInviteSchema),
  orgInvitesController.createInvite,
);

customerVendorInviteRoutes.get(
  '/',
  checkPermission(PERMISSIONS.PARTNER_INVITE.VIEW),
  validateQuery(listSentInvitesQuerySchema),
  orgInvitesController.listSentInvites,
);

customerVendorInviteRoutes.post(
  '/:id/revoke',
  checkPermission(PERMISSIONS.PARTNER_INVITE.REVOKE, { legacyOwnerOnly: true }),
  orgInvitesController.revokeInvite,
);

/**
 * Invites a MEMBER of this org routed here, awaiting one of its owners, mounted at
 * /api/v1/customer/orgs/:orgId/incoming-invites.
 *
 *   GET  /              the queue — any member
 *   POST /:id/finalize  approve: creates the link, live immediately — owner
 *   POST /:id/decline   refuse: the invite ends as rejected — owner
 *
 * Note the face is NOT inverted here the way it is for sent invites above: this org was
 * invited to BE a customer, so the tree's portal is the invite's own `invitee_role` (the
 * counterparty is the vendor it would gain). Only owners may act — that split, a member picks
 * the org and an owner commits the company, is the entire reason `org_selected` exists.
 */
export const customerIncomingInviteRoutes = Router({ mergeParams: true });

customerIncomingInviteRoutes.use(authenticate, loadMembership);

customerIncomingInviteRoutes.get(
  '/',
  checkPermission(PERMISSIONS.INCOMING_INVITE.VIEW),
  validateQuery(listInviteQueueQuerySchema),
  orgInvitesController.listIncoming,
);

customerIncomingInviteRoutes.post(
  '/:id/finalize',
  checkPermission(PERMISSIONS.INCOMING_INVITE.ACCEPT, { legacyOwnerOnly: true }),
  orgInvitesController.finalizeIncoming,
);

customerIncomingInviteRoutes.post(
  '/:id/decline',
  checkPermission(PERMISSIONS.INCOMING_INVITE.DECLINE, { legacyOwnerOnly: true }),
  orgInvitesController.declineIncoming,
);
