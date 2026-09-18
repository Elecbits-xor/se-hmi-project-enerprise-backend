import type { Request, Response } from 'express';
import createError from 'http-errors';
import type { OrgFace } from '../../shared/constants/constants.js';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createMembersRepository } from '../members/members.repository.js';
import { createPermissionsRepository } from './permissions.repository.js';
import type {
  AccessSelectionInput,
  AssignFromGroupInput,
  CreatePermissionGroupInput,
  UpdatePermissionGroupInput,
} from './permissions.schema.js';
import { createPermissionsService } from './permissions.service.js';

/** Composition root: the permissions service over the request-scoped db. */
const service = (req: Request) =>
  createPermissionsService({
    repo: createPermissionsRepository(req.db),
    members: createMembersRepository(req.db),
  });

/**
 * The caller's membership, with its portal narrowed to an org face.
 *
 * The catalogue covers the two org faces only, so a platform membership has no tree to read
 * and no groups to assign. That is a 500 rather than a 403: the platform routes don't mount
 * this router, so reaching here on a platform face means we mounted it wrong — the same call
 * `loadPlatformMembership` makes in the mirror case.
 */
const orgMembership = (
  req: Request,
): {
  membershipId: string;
  orgId: string;
  portalType: OrgFace;
  role: string;
  isOwner: boolean;
} => {
  const membership = req.membership;
  if (!membership) throw createError(403, 'No organization membership');
  if (membership.portalType === 'platform') {
    throw createError(500, 'Permissions are not resolved on the platform portal');
  }
  return { ...membership, portalType: membership.portalType };
};

/**
 * `:membershipId` as a uuid. Checked here rather than left to the service because a non-uuid
 * would reach Postgres as a cast error, which surfaces as a 500 instead of the 400 it is.
 */
const membershipIdOf = (req: Request): string => {
  const { membershipId } = req.params;
  if (!membershipId || !isUuid(membershipId)) {
    throw createError(400, 'Invalid membership id');
  }
  return membershipId;
};

/**
 * `:groupId` as given. Group ids are text (`grp_…`), not uuids, so there is no cast to fail —
 * an unknown id simply finds no row and the service 404s.
 */
const groupIdOf = (req: Request): string => {
  const { groupId } = req.params;
  if (!groupId) throw createError(400, 'Invalid group id');
  return groupId;
};

/**
 * HTTP layer for the permission catalogue and a member's access.
 *
 * Nothing here reads a portal from the request body or query: the face comes from
 * `req.membership`, which `loadMembership` resolved from the database. That is what stops a
 * customer owner from asking for the vendor tree and granting access through it.
 */
export const permissionsController = {
  /** The catalogue an owner picks from — readable by any member, so the UI can explain a denial. */
  hierarchy: async (req: Request, res: Response): Promise<void> => {
    const { orgId, portalType } = orgMembership(req);
    res.json(await service(req).getHierarchy(orgId, portalType));
  },

  /** What the caller themselves may do. The client's `useCan` source. */
  me: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getMyPermissions(orgMembership(req)));
  },

  /** A member's STORED selection — what was ticked, which is what a PUT echoes back. */
  memberAccess: async (req: Request, res: Response): Promise<void> => {
    const { orgId, portalType } = orgMembership(req);
    res.json(await service(req).getMemberAccess(orgId, portalType, membershipIdOf(req)));
  },

  /** Replaces a member's access with exactly what was sent. */
  replaceMemberAccess: async (req: Request, res: Response): Promise<void> => {
    const { orgId, portalType } = orgMembership(req);
    const selection: AccessSelectionInput = req.body;
    res.json(
      await service(req).replaceMemberAccess(
        orgId,
        portalType,
        membershipIdOf(req),
        selection,
      ),
    );
  },

  /** The audit view: every effective key with the groups, ticks and dependencies behind it. */
  effectivePermissions: async (req: Request, res: Response): Promise<void> => {
    const { orgId, portalType } = orgMembership(req);
    res.json(
      await service(req).getEffectivePermissions(orgId, portalType, membershipIdOf(req)),
    );
  },

  /** Applies a role template to a member: access becomes that group, role becomes its name. */
  assignFromGroup: async (req: Request, res: Response): Promise<void> => {
    const { orgId, portalType } = orgMembership(req);
    const { groupId }: AssignFromGroupInput = req.body;
    const membershipId = membershipIdOf(req);
    const access = await service(req).assignFromGroup(
      orgId,
      portalType,
      membershipId,
      groupId,
    );
    req.log.info({ orgId, portalType, membershipId, groupId }, 'role template assigned');
    res.json(access);
  },

  /** The role names in use plus the org's role templates, for the invite dialog's picker. */
  roleNames: async (req: Request, res: Response): Promise<void> => {
    const { orgId, portalType } = orgMembership(req);
    res.json(await service(req).listRoleNames(orgId, portalType));
  },

  /** This org's role templates on this face, each with its stored selection. */
  listGroups: async (req: Request, res: Response): Promise<void> => {
    const { orgId, portalType } = orgMembership(req);
    res.json(await service(req).listPermissionGroups(orgId, portalType));
  },

  getGroup: async (req: Request, res: Response): Promise<void> => {
    const { orgId, portalType } = orgMembership(req);
    res.json(await service(req).getPermissionGroup(orgId, portalType, groupIdOf(req)));
  },

  createGroup: async (req: Request, res: Response): Promise<void> => {
    const { orgId, portalType } = orgMembership(req);
    const input: CreatePermissionGroupInput = req.body;
    const group = await service(req).createPermissionGroup(orgId, portalType, input);
    req.log.info({ orgId, portalType, groupId: group.id }, 'role template created');
    res.status(201).json(group);
  },

  /**
   * Edits a template. Logged because it is a grant change for everyone holding the template at
   * once, without any of their memberships being touched.
   */
  updateGroup: async (req: Request, res: Response): Promise<void> => {
    const { orgId, portalType } = orgMembership(req);
    const input: UpdatePermissionGroupInput = req.body;
    const groupId = groupIdOf(req);
    const group = await service(req).updatePermissionGroup(
      orgId,
      portalType,
      groupId,
      input,
    );
    req.log.info(
      { orgId, portalType, groupId, isContentChanged: input.groupIds !== undefined },
      'role template updated',
    );
    res.json(group);
  },

  deleteGroup: async (req: Request, res: Response): Promise<void> => {
    const { orgId, portalType } = orgMembership(req);
    const groupId = groupIdOf(req);
    await service(req).deletePermissionGroup(orgId, portalType, groupId);
    req.log.info({ orgId, portalType, groupId }, 'role template deleted');
    res.status(204).end();
  },
};
