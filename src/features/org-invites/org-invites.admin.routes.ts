import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadAdminOrgAccess } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { orgInvitesController } from './org-invites.controller.js';
import {
  createOrgInviteSchema,
  listSentInvitesQuerySchema,
} from './org-invites.schema.js';

/**
 * Vendor invites sent from the ADMIN console, mounted at
 * /api/v1/admin/orgs/:orgId/vendor-invites.
 *
 *   POST /            invite a vendor by email
 *   GET  /            a page of vendor invites this org sent
 *   POST /:id/revoke  revoke a pending invite
 *
 * Not a mount of the customer router. That router runs `loadMembership`, which has no face to
 * resolve on this tree, and its controller picks the invitee role by inverting
 * `membership.portalType`. The handlers here call the same service with the role fixed to
 * `vendor`. The permission keys are the ones the customer tree already uses: an owner passes,
 * and a delegated member passes when that face granted the key.
 */
export const adminVendorInviteRoutes = Router({ mergeParams: true });

adminVendorInviteRoutes.use(authenticate, loadAdminOrgAccess);

adminVendorInviteRoutes.post(
  '/',
  checkPermission(PERMISSIONS.PARTNER_INVITE.CREATE, { legacyOwnerOnly: true }),
  validateBody(createOrgInviteSchema),
  orgInvitesController.createAdminVendorInvite,
);

adminVendorInviteRoutes.get(
  '/',
  checkPermission(PERMISSIONS.PARTNER_INVITE.VIEW),
  validateQuery(listSentInvitesQuerySchema),
  orgInvitesController.listAdminVendorInvites,
);

adminVendorInviteRoutes.post(
  '/:id/revoke',
  checkPermission(PERMISSIONS.PARTNER_INVITE.REVOKE, { legacyOwnerOnly: true }),
  orgInvitesController.revokeAdminVendorInvite,
);
