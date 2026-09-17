import createError from 'http-errors';
import type { OrgFace } from '../../shared/constants/constants.js';
import {
  OWNER_ROLE,
  STANDARD_ACCESS_GROUP_KEY,
  isOwnerRole,
} from '../../shared/constants/constants.js';
import type { MembersRepository } from '../members/members.repository.js';
import { buildHierarchy, toEffectivePermissions } from './permissions.dto.js';
import { HIDDEN_GROUP_KEYS, routeMapFor } from './permissions.constants.js';
import type { PermissionsRepository } from './permissions.repository.js';
import type { AccessSelectionInput } from './permissions.schema.js';
import type {
  EffectivePermissions,
  MemberAccess,
  MyPermissions,
  PermissionHierarchy,
  RoleNames,
} from './permissions.schema.js';

/**
 * Permissions business logic: the catalogue an owner picks from, what a member's access
 * resolves to, and the validated write that replaces it. Functions + DI.
 *
 * Two invariants shape every function here:
 *
 *  - **Owners are not permission-resolved.** They bypass `checkPermission` entirely, so their
 *    effective set is empty rather than "everything". Every response that could be read as a
 *    capability list carries `isOwner` beside it, and a caller must read that flag first.
 *  - **A face never sees the other's catalogue.** The portal comes from the caller's own
 *    membership (the tree bound it), never from a query parameter, so a customer owner cannot
 *    ask for the vendor tree and grant access through it.
 */
export const createPermissionsService = (deps: {
  repo: PermissionsRepository;
  members: MembersRepository;
}) => {
  const { repo, members } = deps;

  /**
   * The catalogue as a nested forest: the portal's system groups plus this org's custom ones.
   *
   * Five loads then one pure build, rather than a query per node — the tree is ~80 groups deep
   * in places and a recursive fetch would be hundreds of round trips for data that changes
   * about once a release.
   */
  const getHierarchy = async (
    orgId: string,
    portalType: OrgFace,
  ): Promise<PermissionHierarchy> => {
    const [groups, permissions, dependencies] = await Promise.all([
      repo.listGroups(orgId, portalType),
      repo.listPermissions(portalType),
      repo.listDependencies(portalType),
    ]);

    // The edge loads are scoped to the groups we just resolved, so they can't return a link
    // into another org's custom group even if one exists.
    const groupIds = groups.map((g) => g.id);
    const [groupChildren, groupPermissions] = await Promise.all([
      repo.listGroupChildren(groupIds),
      repo.listGroupPermissions(groupIds),
    ]);

    return {
      portalType,
      groups: buildHierarchy({
        groups,
        permissions,
        groupChildren,
        groupPermissions,
        dependencies,
        routes: routeMapFor(portalType),
        hiddenGroupKeys: HIDDEN_GROUP_KEYS,
      }),
    };
  };

  /**
   * What the caller themselves may do — the client's `useCan` source.
   *
   * An owner short-circuits without resolving: the query's answer would be ignored by the gate
   * anyway, and returning the whole catalogue would invite a client to diff it against the
   * tree as if it were a grant.
   */
  const getMyPermissions = async (membership: {
    membershipId: string;
    portalType: OrgFace;
    role: string;
    isOwner: boolean;
  }): Promise<MyPermissions> => {
    if (membership.isOwner) {
      return { isOwner: true, role: membership.role, permissions: [] };
    }
    return {
      isOwner: false,
      role: membership.role,
      permissions: await repo.resolveKeys(membership.membershipId, membership.portalType),
    };
  };

  /**
   * Resolves `:membershipId` to a member of the CALLER's org and portal, or 404s.
   *
   * Every access read and write goes through this: the id arrives in the path, so without it
   * an owner of one org could name a membership in another and read or rewrite its access. The
   * 404 (not 403) is deliberate — a member of another org must not be distinguishable from one
   * that doesn't exist.
   */
  const requireMember = async (
    orgId: string,
    portalType: OrgFace,
    membershipId: string,
  ) => {
    const member = await members.findMember(orgId, portalType, membershipId);
    if (!member) throw createError(404, 'Member not found');
    return member;
  };

  /** A member's STORED access — what was ticked, which is what a PUT echoes back. */
  const getMemberAccess = async (
    orgId: string,
    portalType: OrgFace,
    membershipId: string,
  ): Promise<MemberAccess> => {
    const member = await requireMember(orgId, portalType, membershipId);
    const access = await repo.findMembershipAccess(membershipId);
    return {
      membershipId,
      role: member.role,
      // Owners hold everything regardless of what is stored, so an empty selection here does
      // not mean "no access" for them. The flag is the only way a client can tell.
      isOwner: isOwnerRole(member.role),
      groupIds: access.groupIds,
      permissionIds: access.permissionIds,
    };
  };

  /**
   * Replaces a member's access with exactly what was sent.
   *
   * Unknown or unusable ids are a 400 rather than being dropped: an owner who ticks a group
   * that has since been deleted, or one belonging to another org, must be told — silently
   * saving a smaller set than they chose is how someone ends up with less access than the UI
   * showed them.
   *
   * Owners are refused outright. Their access is not resolved, so rows written here would be
   * dead until the day they are demoted, at which point access nobody remembers granting would
   * come alive.
   */
  const replaceMemberAccess = async (
    orgId: string,
    portalType: OrgFace,
    membershipId: string,
    selection: AccessSelectionInput,
  ): Promise<MemberAccess> => {
    const member = await requireMember(orgId, portalType, membershipId);
    if (isOwnerRole(member.role)) {
      throw createError(409, 'An owner already has full access', {
        code: 'MEMBER_IS_OWNER',
      });
    }

    const { groupIds, permissionIds } = await resolveSelection(
      selection,
      orgId,
      portalType,
    );

    await repo.replaceMembershipAccess(membershipId, groupIds, permissionIds);
    return {
      membershipId,
      role: member.role,
      isOwner: false,
      groupIds,
      permissionIds,
    };
  };

  /**
   * Validates a selection against what this org may actually assign on this face, and applies
   * the empty-means-Standard-Access default.
   *
   * Shared with the invitation path, which carries the same selection on the invite and needs
   * it checked at create time — not at accept time, when the person who chose it is gone.
   */
  const resolveSelection = async (
    selection: AccessSelectionInput,
    orgId: string,
    portalType: OrgFace,
  ): Promise<{ groupIds: string[]; permissionIds: string[] }> => {
    const [assignableGroupIds, existingPermissionIds] = await Promise.all([
      repo.filterAssignableGroupIds(selection.groupIds, orgId, portalType),
      repo.filterExistingPermissionIds(selection.permissionIds, portalType),
    ]);

    // Compare counts, not contents: the filters drop anything unknown, on the wrong face, or
    // owned by another org, so a short result means at least one id was one of those. The
    // message doesn't say which — an owner probing ids would otherwise learn whether a group
    // exists in a tenant they can't see.
    if (assignableGroupIds.length !== new Set(selection.groupIds).size) {
      throw createError(400, 'One or more groups are not assignable', {
        code: 'UNKNOWN_GROUP',
      });
    }
    if (existingPermissionIds.length !== new Set(selection.permissionIds).size) {
      throw createError(400, 'One or more permissions do not exist', {
        code: 'UNKNOWN_PERMISSION',
      });
    }

    if (assignableGroupIds.length > 0 || existingPermissionIds.length > 0) {
      return { groupIds: assignableGroupIds, permissionIds: existingPermissionIds };
    }
    return standardAccess(portalType);
  };

  /**
   * The access an invitation grants at the moment it is accepted.
   *
   * The selection was validated when the invite was sent, but days may have passed: a custom
   * group can have been deleted since. Unlike `resolveSelection` this drops what no longer
   * exists instead of refusing — the invitee did nothing wrong and cannot fix the invite, so
   * failing the accept would strand them outside the org. If nothing survives, they get
   * Standard Access, the same default an invite that picked nothing gets.
   */
  const resolveAcceptedAccess = async (
    stored: { groupIds: string[]; permissionIds: string[] },
    orgId: string,
    portalType: OrgFace,
  ): Promise<{ groupIds: string[]; permissionIds: string[] }> => {
    const [groupIds, permissionIds] = await Promise.all([
      repo.filterAssignableGroupIds(stored.groupIds, orgId, portalType),
      repo.filterExistingPermissionIds(stored.permissionIds, portalType),
    ]);
    if (groupIds.length > 0 || permissionIds.length > 0)
      return { groupIds, permissionIds };
    return standardAccess(portalType);
  };

  /**
   * The portal's Standard Access group as a selection — the default when nothing was picked.
   *
   * A missing group is a seeding failure, not a caller error — proceeding would hand the member
   * an account that 403s on everything, which reads like a permissions bug for weeks.
   */
  const standardAccess = async (
    portalType: OrgFace,
  ): Promise<{ groupIds: string[]; permissionIds: string[] }> => {
    const standardAccessId = await repo.findStandardAccessGroupId(
      STANDARD_ACCESS_GROUP_KEY,
      portalType,
    );
    if (!standardAccessId) {
      throw createError(500, 'The default access group is missing', {
        code: 'STANDARD_ACCESS_MISSING',
      });
    }
    return { groupIds: [standardAccessId], permissionIds: [] };
  };

  /**
   * The audit view an owner reads to answer "why does this member have this?".
   *
   * Informational only — the gate reads the flat key set, not this. An owner's is empty for
   * the same reason `getMyPermissions` is: there is nothing to attribute when the check is
   * skipped.
   */
  const getEffectivePermissions = async (
    orgId: string,
    portalType: OrgFace,
    membershipId: string,
  ): Promise<EffectivePermissions> => {
    const member = await requireMember(orgId, portalType, membershipId);
    const isOwner = isOwnerRole(member.role);
    if (isOwner) return { membershipId, isOwner: true, permissions: [] };

    const [rows, permissions] = await Promise.all([
      repo.resolveSources(membershipId, portalType),
      // The dependency rows name the permission that pulled each one in by ID; the response
      // exposes keys, so the catalogue is loaded to translate. Not a join in the CTE: the
      // provenance query already unions four ways and this is a flat lookup.
      repo.listPermissions(portalType),
    ]);

    return toEffectivePermissions(
      membershipId,
      false,
      rows,
      new Map(permissions.map((p) => [p.id, p.key])),
    );
  };

  /** The role names already in use, for the invite dialog's suggestions. */
  const listRoleNames = async (
    orgId: string,
    portalType: OrgFace,
  ): Promise<RoleNames> => ({
    roles: await repo.listRoleNamesInUse(orgId, portalType, OWNER_ROLE),
  });

  return {
    getHierarchy,
    getMyPermissions,
    getMemberAccess,
    replaceMemberAccess,
    resolveSelection,
    resolveAcceptedAccess,
    getEffectivePermissions,
    listRoleNames,
  };
};

export type PermissionsService = ReturnType<typeof createPermissionsService>;
