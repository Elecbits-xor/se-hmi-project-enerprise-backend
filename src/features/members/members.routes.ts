import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership, requireOwner } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { membersController } from './members.controller.js';
import { updateMemberRoleSchema } from './members.schema.js';

/**
 * Org members (roster) routes — mounted at /api/v1/customer/orgs/:orgId/members.
 *
 *   GET    /                 -> 200 OrgMember[]   (the org's members on this portal)
 *   PATCH  /:membershipId     { role }  -> 200 OrgMember   (admin / member / custom; never owner)
 *   POST   /:membershipId/owner         -> 200 OrgMember   (transfer ownership; old owner -> admin)
 *   DELETE /:membershipId     -> 204   (remove a member)
 *
 * Reading the roster is open to every member of the org face, so anyone can pick a teammate (a
 * schedule stage's assignees, say). Changing it stays owner-only, matching the invitations
 * routes. One owner per org face: the owner can't be renamed or removed until ownership is
 * transferred (enforced in the service/repo and by the `memberships_one_owner_uq` index).
 * `mergeParams` so `:orgId` reaches loadMembership.
 */
export const membersRoutes = Router({ mergeParams: true });

membersRoutes.use(authenticate, loadMembership);

membersRoutes.get('/', membersController.list);
membersRoutes.patch(
  '/:membershipId',
  requireOwner,
  validateBody(updateMemberRoleSchema),
  membersController.updateRole,
);
membersRoutes.post('/:membershipId/owner', requireOwner, membersController.makeOwner);
membersRoutes.delete('/:membershipId', requireOwner, membersController.remove);
