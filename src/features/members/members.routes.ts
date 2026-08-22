import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership, requireRole } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { membersController } from './members.controller.js';
import { updateMemberRoleSchema } from './members.schema.js';

/**
 * Org members (roster) routes — mounted at /api/v1/customer/orgs/:orgId/members.
 *
 *   GET    /                 -> 200 OrgMember[]   (the org's members on this portal)
 *   PATCH  /:membershipId     { role }  -> 200 OrgMember   (change a member's role)
 *   DELETE /:membershipId     -> 204   (remove a member)
 *
 * Owner-only, matching the invitations routes. The last-owner guard is enforced in the
 * service/repo. `mergeParams` so `:orgId` reaches loadMembership.
 */
export const membersRoutes = Router({ mergeParams: true });

membersRoutes.use(authenticate, loadMembership, requireRole('owner'));

membersRoutes.get('/', membersController.list);
membersRoutes.patch(
  '/:membershipId',
  validateBody(updateMemberRoleSchema),
  membersController.updateRole,
);
membersRoutes.delete('/:membershipId', membersController.remove);
