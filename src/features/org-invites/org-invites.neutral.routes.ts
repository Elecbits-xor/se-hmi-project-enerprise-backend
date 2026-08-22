import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { orgInvitesController } from './org-invites.controller.js';
import { acceptInviteSchema, listInviteQueueQuerySchema } from './org-invites.schema.js';

/**
 * The invitee's own side, mounted portal-neutrally at /api/v1/invites. Same controller as the
 * two portal trees (org-invites.routes.ts, org-invites.vendor.routes.ts); a separate file
 * because this one binds no portal at all.
 *
 *   GET  /              the inbox — every invite awaiting this email
 *   POST /:id/accept    accept through one of the caller's orgs `{ orgId }`
 *   POST /:id/reject    decline an invite addressed to them
 *
 * Neutral by necessity, not preference: an invite is addressed to a PERSON, who may connect
 * through any of their faces — or hold none yet, which is exactly the case a portal-scoped
 * mount would lock out. Nothing here may call `portalOf(req)`; the face an invite needs comes
 * from its own `invitee_role` instead.
 *
 * Authenticated but NOT org-scoped, so `loadMembership` deliberately does not run: it resolves
 * `:orgId` from the path and this tree has none, and demanding a membership up front would
 * shut out the very invitee who has yet to create an org. The caller's identity is their
 * verified email, so an invite is only ever visible to the address it was sent to — and one
 * belonging to someone else answers 404, not 403, since an id alone must not confirm that a
 * third party was invited.
 */
export const inviteInboxRoutes = Router();

inviteInboxRoutes.use(authenticate);

inviteInboxRoutes.get(
  '/',
  validateQuery(listInviteQueueQuerySchema),
  orgInvitesController.listInbox,
);

inviteInboxRoutes.post(
  '/:id/accept',
  validateBody(acceptInviteSchema),
  orgInvitesController.acceptInvite,
);

inviteInboxRoutes.post('/:id/reject', orgInvitesController.rejectInvite);
