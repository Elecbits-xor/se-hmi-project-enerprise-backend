import { randomUUID } from 'node:crypto';
import createError from 'http-errors';
import type { OrgFace } from '../../shared/constants/constants.js';
import {
  OWNER_ROLE,
  STANDARD_ACCESS_GROUP_KEY,
  isOwnerRole,
} from '../../shared/constants/constants.js';
import type { MembersRepository } from '../members/members.repository.js';
import {
  buildHierarchy,
  toEffectivePermissions,
  toPermissionGroup,
} from './permissions.dto.js';
import { HIDDEN_GROUP_KEYS, routeMapFor } from './permissions.constants.js';
import type { GroupRow, PermissionsRepository } from './permissions.repository.js';
import type {
  AccessSelectionInput,
  CreatePermissionGroupInput,
  UpdatePermissionGroupInput,
} from './permissions.schema.js';
import type {
  EffectivePermissions,
  MemberAccess,
  MyPermissions,
  PermissionGroup,
  PermissionGroupList,
  PermissionHierarchy,
  RoleNames,
} from './permissions.schema.js';

/**
 * A role template's key, from its name: `Procurement Lead` -> `custom-procurement-lead`.
 *
 * Prefixed so a template can never take a system group's key, which matters beyond tidiness:
 * `HIDDEN_GROUP_KEYS` hides groups BY KEY, so a template named "Standard Access" would otherwise
 * vanish from the tree. A name with nothing sluggable in it gets a random suffix instead; the
 * name check in the service is what keeps those unique.
 */
const templateKeyOf = (name: string): string => {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `custom-${slug || randomUUID().slice(0, 8)}`;
};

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

  /**
   * Standard Access is a hidden bundle. The editor cannot tick that folder, so a stored id
   * for it looks like "nothing picked" and Save would not change the gate. Expand it to the
   * permission ids it holds so the visible folders show as checked and a PUT can drop it.
   */
  const explodeHiddenGroups = async (
    selection: { groupIds: string[]; permissionIds: string[] },
    portalType: OrgFace,
  ): Promise<{ groupIds: string[]; permissionIds: string[] }> => {
    const hiddenIds = (
      await Promise.all(
        [...HIDDEN_GROUP_KEYS].map((key) => repo.findStandardAccessGroupId(key, portalType)),
      )
    ).filter((id): id is string => Boolean(id));
    const hidden = new Set(hiddenIds);
    const keptGroupIds = selection.groupIds.filter((id) => !hidden.has(id));
    const explodedGroupIds = selection.groupIds.filter((id) => hidden.has(id));
    if (explodedGroupIds.length === 0) {
      return {
        groupIds: [...new Set(keptGroupIds)],
        permissionIds: [...new Set(selection.permissionIds)],
      };
    }
    const held = await repo.listGroupPermissions(explodedGroupIds);
    return {
      groupIds: [...new Set(keptGroupIds)],
      permissionIds: [
        ...new Set([...selection.permissionIds, ...held.map((row) => row.permissionId)]),
      ],
    };
  };

  /** A member's STORED access — what was ticked, which is what a PUT echoes back. */
  const getMemberAccess = async (
    orgId: string,
    portalType: OrgFace,
    membershipId: string,
  ): Promise<MemberAccess> => {
    const member = await requireMember(orgId, portalType, membershipId);
    const access = await explodeHiddenGroups(
      await repo.findMembershipAccess(membershipId),
      portalType,
    );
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
    if (isOwnerRole(member.role)) throw memberIsOwner();

    // Empty means empty: the editor's "nothing picked" is not Standard Access. That default
    // is only for invites that skip the access step. Hidden bundles are exploded first so
    // Save cannot keep Standard Access while the tree looks like a subset.
    const { groupIds, permissionIds } = await validateSelection(
      await explodeHiddenGroups(selection, portalType),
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
   * Applies a role template to a member: their access becomes exactly that group (by
   * reference, so a later edit to the template reaches them), and their role label becomes the
   * template's name. The convenience over `PUT .../access` is the label — the two are written
   * together so they can't disagree.
   *
   * A system group is not a template and reads as missing, as does another org's: only this
   * org's custom groups carry a name meant to be worn as a role.
   */
  const assignFromGroup = async (
    orgId: string,
    portalType: OrgFace,
    membershipId: string,
    groupId: string,
  ): Promise<MemberAccess> => {
    const member = await requireMember(orgId, portalType, membershipId);
    if (isOwnerRole(member.role)) throw memberIsOwner();
    const group = await requireCustomGroup(orgId, portalType, groupId);

    // The repository re-checks "not owner" inside its own write; losing that race is the same
    // answer as losing it here.
    const assigned = await repo.assignGroupAsRole(
      membershipId,
      group.id,
      group.name,
      OWNER_ROLE,
    );
    if (!assigned) throw memberIsOwner();

    return {
      membershipId,
      role: group.name,
      isOwner: false,
      groupIds: [group.id],
      permissionIds: [],
    };
  };

  const memberIsOwner = () =>
    createError(409, 'An owner already has full access', { code: 'MEMBER_IS_OWNER' });

  /**
   * Checks every id in a selection is assignable by this org on this face, and returns it
   * de-duplicated. No default is applied — callers decide what empty means.
   */
  const validateSelection = async (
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
    return { groupIds: assignableGroupIds, permissionIds: existingPermissionIds };
  };

  /** One of this org's role templates, or a 404 — system groups and other orgs' read as missing. */
  const requireCustomGroup = async (
    orgId: string,
    portalType: OrgFace,
    groupId: string,
  ) => {
    const group = await repo.findCustomGroup(orgId, portalType, groupId);
    if (!group) throw createError(404, 'Role template not found');
    return group;
  };

  /** Groups as the template routes return them: each with its stored (root-only) selection. */
  const withSelections = async (groups: GroupRow[]): Promise<PermissionGroup[]> => {
    const ids = groups.map((g) => g.id);
    const [children, held] = await Promise.all([
      repo.listGroupChildren(ids),
      repo.listGroupPermissions(ids),
    ]);
    return groups.map((g) => toPermissionGroup(g, children, held));
  };

  /**
   * Refuses a name another of this org's templates already reads as. Checked by name rather
   * than left to the key index alone, because two names can slug differently and still read
   * the same to an owner picking from a list.
   */
  const assertNameFree = async (
    orgId: string,
    portalType: OrgFace,
    name: string,
    exceptGroupId?: string,
  ): Promise<void> => {
    if (await repo.isCustomGroupNameTaken(orgId, portalType, name, exceptGroupId)) {
      throw templateNameTaken();
    }
  };

  const templateNameTaken = () =>
    createError(409, 'A role template with that name already exists', {
      code: 'ROLE_TEMPLATE_EXISTS',
    });

  /** This org's role templates on this face, each with what it grants. */
  const listPermissionGroups = async (
    orgId: string,
    portalType: OrgFace,
  ): Promise<PermissionGroupList> => ({
    groups: await withSelections(await repo.listCustomGroups(orgId, portalType)),
  });

  const getPermissionGroup = async (
    orgId: string,
    portalType: OrgFace,
    groupId: string,
  ): Promise<PermissionGroup> => {
    const group = await requireCustomGroup(orgId, portalType, groupId);
    const [withSelection] = await withSelections([group]);
    return withSelection as PermissionGroup;
  };

  /**
   * Creates a role template assigned to nobody.
   *
   * The selection is validated exactly as a member's is, but an empty one stays empty: Standard
   * Access is what a PERSON gets when nobody picked anything for them, while an empty template
   * is just one an owner hasn't filled in yet.
   */
  const createPermissionGroup = async (
    orgId: string,
    portalType: OrgFace,
    input: CreatePermissionGroupInput,
  ): Promise<PermissionGroup> => {
    await assertNameFree(orgId, portalType, input.name);
    const { groupIds, permissionIds } = await validateSelection(input, orgId, portalType);

    const created = await repo.createCustomGroup({
      key: templateKeyOf(input.name),
      name: input.name,
      description: input.description || null,
      orgId,
      portalType,
      groupIds,
      permissionIds,
    });
    if ('reason' in created) throw templateNameTaken();
    return getPermissionGroup(orgId, portalType, created.id);
  };

  /**
   * Renames a template and/or replaces what it grants. Everyone holding it picks the change up
   * on their next request — nothing was copied onto them, so there is nothing to sync.
   *
   * A new selection may not include the template itself, or any group that already includes it:
   * that edge would close a cycle.
   */
  const updatePermissionGroup = async (
    orgId: string,
    portalType: OrgFace,
    groupId: string,
    input: UpdatePermissionGroupInput,
  ): Promise<PermissionGroup> => {
    const group = await requireCustomGroup(orgId, portalType, groupId);

    const isRenamed = input.name !== undefined && input.name !== group.name;
    if (isRenamed) await assertNameFree(orgId, portalType, input.name as string, groupId);

    let contents: { groupIds: string[]; permissionIds: string[] } | undefined;
    if (input.groupIds !== undefined && input.permissionIds !== undefined) {
      contents = await validateSelection(
        { groupIds: input.groupIds, permissionIds: input.permissionIds },
        orgId,
        portalType,
      );
      if (await repo.reachesGroup(contents.groupIds, groupId)) {
        throw createError(400, 'A role template cannot include itself', {
          code: 'GROUP_CYCLE',
        });
      }
    }

    const updated = await repo.updateCustomGroup(groupId, {
      name: isRenamed
        ? {
            from: group.name,
            to: input.name as string,
            key: templateKeyOf(input.name as string),
          }
        : undefined,
      description:
        input.description === undefined ? undefined : input.description || null,
      contents,
      ownerRole: OWNER_ROLE,
    });
    if ('reason' in updated) throw templateNameTaken();
    return getPermissionGroup(orgId, portalType, groupId);
  };

  /**
   * Deletes a template nobody holds. One that is held is a 409 carrying the count, rather than
   * a cascade: deleting it would silently strip those members of the access it granted.
   */
  const deletePermissionGroup = async (
    orgId: string,
    portalType: OrgFace,
    groupId: string,
  ): Promise<void> => {
    const outcome = await repo.deleteCustomGroup(orgId, portalType, groupId);
    if ('ok' in outcome) return;
    if (outcome.reason === 'not_found') throw createError(404, 'Role template not found');
    const noun = outcome.count === 1 ? 'member holds' : 'members hold';
    throw createError(
      409,
      `${outcome.count} ${noun} this role template. Give them different access first.`,
      { code: 'ROLE_TEMPLATE_IN_USE', details: { memberCount: outcome.count } },
    );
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
    const valid = await validateSelection(selection, orgId, portalType);
    if (valid.groupIds.length > 0 || valid.permissionIds.length > 0) return valid;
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

  /** The role names in use plus every role template's, for the invite dialog's suggestions. */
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
    assignFromGroup,
    resolveSelection,
    resolveAcceptedAccess,
    getEffectivePermissions,
    listRoleNames,
    listPermissionGroups,
    getPermissionGroup,
    createPermissionGroup,
    updatePermissionGroup,
    deletePermissionGroup,
  };
};

export type PermissionsService = ReturnType<typeof createPermissionsService>;
