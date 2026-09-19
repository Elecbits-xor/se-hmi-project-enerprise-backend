import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createMembersRepository } from './members.repository.js';
import type { UpdateMemberRoleInput } from './members.schema.js';
import { createMembersService } from './members.service.js';

/** Composition root: build the members service with a request-scoped repository. */
const service = (req: Request) =>
  createMembersService({ repo: createMembersRepository(req.db) });

/**
 * HTTP layer for the org roster. `authenticate` + `loadMembership` + `requireOwner`
 * ran, so the caller is the org owner; the org and portal come from `req.membership`.
 */
export const membersController = {
  list: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    res.json(
      await service(req).listMembers(req.membership.orgId, req.membership.portalType),
    );
  },

  updateRole: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { membershipId } = req.params;
    if (!isUuid(membershipId)) throw createError(400, 'Invalid membership id');

    const { role }: UpdateMemberRoleInput = req.body;
    res.json(
      await service(req).updateRole(
        req.membership.orgId,
        req.membership.portalType,
        membershipId,
        role,
      ),
    );
  },

  makeOwner: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { membershipId } = req.params;
    if (!isUuid(membershipId)) throw createError(400, 'Invalid membership id');

    const member = await service(req).makeOwner(
      req.membership.orgId,
      req.membership.portalType,
      membershipId,
    );
    // Ownership is the one grant that bypasses every permission check, so who handed it to whom
    // is worth a durable line of its own. The caller was the owner and is now `admin`.
    req.log.info(
      {
        orgId: req.membership.orgId,
        portalType: req.membership.portalType,
        byMembershipId: req.membership.membershipId,
        membershipId,
      },
      'ownership transferred',
    );
    res.json(member);
  },

  remove: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { membershipId } = req.params;
    if (!isUuid(membershipId)) throw createError(400, 'Invalid membership id');

    await service(req).removeMember(
      req.membership.orgId,
      req.membership.portalType,
      membershipId,
    );
    res.status(204).end();
  },
};
