/**
 * Public surface of the partner-invites module (`org_invites`) — an offer from one org to
 * form a customer<->vendor link with the person at an email address.
 *
 * Five routers across three route files, because three different parties act on an invite and
 * two of them do it per portal. All of them drive the SAME controller: the tree a router is
 * mounted under is what supplies the direction, so nothing downstream branches on it.
 *
 *   org-invites.routes.ts         customer tree — invites it sent, and its incoming queue
 *   org-invites.vendor.routes.ts  vendor tree — the mirror
 *   org-invites.neutral.routes.ts the invitee's own inbox (binds no portal)
 *   org-invites.admin.routes.ts  admin console — vendor invites, role fixed to vendor
 *
 * Other code imports from here, not from the individual files.
 */
export {
  customerIncomingInviteRoutes,
  customerVendorInviteRoutes,
} from './org-invites.routes.js';
export {
  vendorCustomerInviteRoutes,
  vendorIncomingInviteRoutes,
} from './org-invites.vendor.routes.js';
export { inviteInboxRoutes } from './org-invites.neutral.routes.js';
export { adminVendorInviteRoutes } from './org-invites.admin.routes.js';
export { registerOrgInvitesDocs } from './org-invites.docs.js';
export type {
  Inbox,
  InboxInvite,
  IncomingInvite,
  InviteActionResult,
  SentOrgInvite,
  SentOrgInviteList,
} from './org-invites.schema.js';
