import {
  and,
  asc,
  count,
  eq,
  exists,
  ilike,
  inArray,
  isNull,
  ne,
  notIlike,
  or,
} from 'drizzle-orm';
import { union } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import {
  membershipGroups,
  membershipPermissions,
  memberships,
  permissionDependencies,
  permissionGroupChildren,
  permissionGroupPermissions,
  permissionGroups,
  permissions,
  users,
} from '../../db/schema/index.js';
import {
  OWNER_ROLE,
  type OrgFace,
  type PortalType,
} from '../../shared/constants/constants.js';
import { GROUP_FIELDS } from './permissions.constants.js';
import type {
  AccessSelection,
  CreateCustomGroupInput,
  CreateCustomGroupOutcome,
  CustomGroupChanges,
  DeleteCustomGroupOutcome,
  DependencyEdge,
  GroupChildEdge,
  GroupPermissionEdge,
  GroupRow,
  PermissionDetailRow,
  PermissionHolderRow,
  UpdateCustomGroupInput,
  UpdateCustomGroupOutcome,
  WalkStep,
} from './permissions.types.js';

/**
 * Permission data access — the only place permission queries are built.
 *
 * Every query goes through the Drizzle query builder. Resolution follows the group hierarchy
 * and the dependency graph to any depth, which SQL would do in one recursive CTE; the builder
 * has no `WITH RECURSIVE`, so `walk` does it a level at a time instead (see there). The cost is
 * a few more round trips per resolve, and that the levels are separate statements: an access
 * edit committing mid-walk can be seen half-applied by that one resolve. The next request sees
 * it whole.
 */

/**
 * `value` as an `ILIKE` pattern that matches it exactly, ignoring case. `ILIKE` reads `%` and `_`
 * as wildcards, so a role or template name containing one is escaped rather than matching more
 * than itself.
 */
const exactPattern = (value: string): string => value.replace(/[\\%_]/g, '\\$&');

/**
 * Every id reachable from `start` by repeatedly applying `next`, `start` included — what a
 * recursive CTE computes, one frontier at a time. Only ids not seen before are passed on, which
 * is also what makes a cycle terminate. The seed validator rejects cycles, but custom groups an
 * owner builds through the API must not hang a resolve.
 */
const walk = async (start: Iterable<string>, next: WalkStep): Promise<Set<string>> => {
  const seen = new Set(start);
  let frontier = [...seen];
  while (frontier.length > 0) {
    const fresh: string[] = [];
    for (const id of await next(frontier)) {
      if (seen.has(id)) continue;
      seen.add(id);
      fresh.push(id);
    }
    frontier = fresh;
  }
  return seen;
};

/** One step down the group tree: the groups the frontier includes. */
const childGroupsOf =
  (db: DbClient): WalkStep =>
  async (groupIds) => {
    const rows = await db.orm
      .select({ id: permissionGroupChildren.childGroupId })
      .from(permissionGroupChildren)
      .where(inArray(permissionGroupChildren.parentGroupId, groupIds));
    return rows.map((r) => r.id);
  };

/** One step up the group tree: the groups that include the frontier. */
const parentGroupsOf =
  (db: DbClient): WalkStep =>
  async (groupIds) => {
    const rows = await db.orm
      .select({ id: permissionGroupChildren.parentGroupId })
      .from(permissionGroupChildren)
      .where(inArray(permissionGroupChildren.childGroupId, groupIds));
    return rows.map((r) => r.id);
  };

/** What the frontier permissions depend on — the forward dependency closure. */
const dependenciesOf =
  (db: DbClient): WalkStep =>
  async (permissionIds) => {
    const rows = await db.orm
      .select({ id: permissionDependencies.dependsOnPermissionId })
      .from(permissionDependencies)
      .where(inArray(permissionDependencies.permissionId, permissionIds));
    return rows.map((r) => r.id);
  };

/** What depends on the frontier permissions — the dependency closure walked backwards. */
const dependentsOf =
  (db: DbClient): WalkStep =>
  async (permissionIds) => {
    const rows = await db.orm
      .select({ id: permissionDependencies.permissionId })
      .from(permissionDependencies)
      .where(inArray(permissionDependencies.dependsOnPermissionId, permissionIds));
    return rows.map((r) => r.id);
  };

export const createPermissionsRepository = (db: DbClient) => ({
  /**
   * The membership's effective permission KEYS. The gate's only read, so it returns the
   * narrowest possible thing — a key list, no rows, no joins the caller must interpret.
   *
   * Three stages, each feeding the next:
   *  1. every group the membership holds, then every group those include, transitively;
   *  2. the permissions those groups hold directly, plus the membership's inline grants;
   *  3. the dependency closure: anything a granted permission cannot work without,
   *     transitively, since a dependency may itself depend on something.
   */
  resolveKeys: async (
    membershipId: string,
    portalType: PortalType,
  ): Promise<string[]> => {
    const [heldGroups, inlineGrants] = await Promise.all([
      db.orm
        .select({ id: membershipGroups.groupId })
        .from(membershipGroups)
        .where(eq(membershipGroups.membershipId, membershipId)),
      db.orm
        .select({ id: membershipPermissions.permissionId })
        .from(membershipPermissions)
        .where(eq(membershipPermissions.membershipId, membershipId)),
    ]);

    const groupIds = await walk(
      heldGroups.map((g) => g.id),
      childGroupsOf(db),
    );
    const groupGrants =
      groupIds.size === 0
        ? []
        : await db.orm
            .select({ id: permissionGroupPermissions.permissionId })
            .from(permissionGroupPermissions)
            .where(inArray(permissionGroupPermissions.groupId, [...groupIds]));

    const permissionIds = await walk(
      [...groupGrants, ...inlineGrants].map((p) => p.id),
      dependenciesOf(db),
    );
    if (permissionIds.size === 0) return [];

    const rows = await db.orm
      .select({ key: permissions.key })
      .from(permissions)
      .where(
        and(
          inArray(permissions.id, [...permissionIds]),
          // The membership's own portal, so a stale grant pointing at the other face's
          // permission (possible if an org's face changed after the grant) can never widen
          // access here.
          eq(permissions.portalType, portalType),
        ),
      );
    return rows.map((r) => r.key);
  },

  /**
   * The reverse of `resolveKeys`: every ACTIVE member of one (org, portal) whose effective set
   * contains the key — used to work out who to notify. Each stage mirrors a forward stage,
   * walked the other way:
   *  1. the permission itself, on the portal (the forward resolve's final filter);
   *  2. it, plus every permission that depends on it, transitively: holding one of those pulls
   *     the target in through the forward dependency closure;
   *  3. groups holding one of those, then every group that includes one of those (forward
   *     walks parent → child, so this walks child → parent).
   * A member qualifies through a granting group, an inline grant of an implying permission, or
   * by being the owner — owners bypass permission checks entirely (`checkPermission`).
   */
  listMembershipsWithPermission: async (
    orgId: string,
    portalType: PortalType,
    key: string,
  ): Promise<PermissionHolderRow[]> => {
    const target = await db.orm
      .select({ id: permissions.id })
      .from(permissions)
      .where(and(eq(permissions.key, key), eq(permissions.portalType, portalType)));

    const implying = await walk(
      target.map((t) => t.id),
      dependentsOf(db),
    );
    const holdingGroups =
      implying.size === 0
        ? []
        : await db.orm
            .select({ id: permissionGroupPermissions.groupId })
            .from(permissionGroupPermissions)
            .where(inArray(permissionGroupPermissions.permissionId, [...implying]));
    const granting = await walk(
      holdingGroups.map((g) => g.id),
      parentGroupsOf(db),
    );

    // An unknown key still reaches the owner, who holds every key there is.
    const qualifies = [eq(memberships.role, OWNER_ROLE)];
    if (granting.size > 0) {
      qualifies.push(
        exists(
          db.orm
            .select({ id: membershipGroups.membershipId })
            .from(membershipGroups)
            .where(
              and(
                eq(membershipGroups.membershipId, memberships.id),
                inArray(membershipGroups.groupId, [...granting]),
              ),
            ),
        ),
      );
    }
    if (implying.size > 0) {
      qualifies.push(
        exists(
          db.orm
            .select({ id: membershipPermissions.membershipId })
            .from(membershipPermissions)
            .where(
              and(
                eq(membershipPermissions.membershipId, memberships.id),
                inArray(membershipPermissions.permissionId, [...implying]),
              ),
            ),
        ),
      );
    }

    return db.orm
      .select({
        membershipId: memberships.id,
        orgId: memberships.orgId,
        portalType: memberships.portalType,
        email: users.email,
        fullName: users.fullName,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.orgId, orgId),
          eq(memberships.portalType, portalType),
          eq(users.isActive, true),
          or(...qualifies),
        ),
      );
  },

  /** Every permission on a portal — the leaves of the hierarchy tree. */
  listPermissions: async (portalType: OrgFace): Promise<PermissionDetailRow[]> =>
    db.orm
      .select({
        id: permissions.id,
        key: permissions.key,
        resource: permissions.resource,
        action: permissions.action,
        description: permissions.description,
      })
      .from(permissions)
      .where(eq(permissions.portalType, portalType))
      .orderBy(asc(permissions.key)),

  /**
   * Groups visible to one org on one portal: the system catalogue plus that org's own custom
   * groups. Another org's custom groups are never returned — the `or` is the tenant boundary
   * for this table, since system rows are shared by design.
   */
  listGroups: async (orgId: string, portalType: OrgFace): Promise<GroupRow[]> =>
    db.orm
      .select({
        id: permissionGroups.id,
        key: permissionGroups.key,
        name: permissionGroups.name,
        orgId: permissionGroups.orgId,
        description: permissionGroups.description,
      })
      .from(permissionGroups)
      .where(
        and(
          eq(permissionGroups.portalType, portalType),
          or(isNull(permissionGroups.orgId), eq(permissionGroups.orgId, orgId)),
        ),
      )
      .orderBy(asc(permissionGroups.name)),

  /** The hierarchy edges among a set of groups. */
  listGroupChildren: async (groupIds: string[]): Promise<GroupChildEdge[]> => {
    if (groupIds.length === 0) return [];
    return db.orm
      .select({
        parentGroupId: permissionGroupChildren.parentGroupId,
        childGroupId: permissionGroupChildren.childGroupId,
      })
      .from(permissionGroupChildren)
      .where(inArray(permissionGroupChildren.parentGroupId, groupIds));
  },

  /** Which permissions each group holds directly. */
  listGroupPermissions: async (groupIds: string[]): Promise<GroupPermissionEdge[]> => {
    if (groupIds.length === 0) return [];
    return db.orm
      .select({
        groupId: permissionGroupPermissions.groupId,
        permissionId: permissionGroupPermissions.permissionId,
      })
      .from(permissionGroupPermissions)
      .where(inArray(permissionGroupPermissions.groupId, groupIds));
  },

  /** Every dependency edge on a portal, for the tree's `dependsOn` and for PUT validation. */
  listDependencies: async (portalType: OrgFace): Promise<DependencyEdge[]> =>
    db.orm
      .select({
        permissionId: permissionDependencies.permissionId,
        dependsOnPermissionId: permissionDependencies.dependsOnPermissionId,
      })
      .from(permissionDependencies)
      .innerJoin(permissions, eq(permissions.id, permissionDependencies.permissionId))
      .where(eq(permissions.portalType, portalType)),

  /** A membership's STORED access — what was ticked, not what it resolves to. */
  findMembershipAccess: async (membershipId: string): Promise<AccessSelection> => {
    const [groups, perms] = await Promise.all([
      db.orm
        .select({ groupId: membershipGroups.groupId })
        .from(membershipGroups)
        .where(eq(membershipGroups.membershipId, membershipId)),
      db.orm
        .select({ permissionId: membershipPermissions.permissionId })
        .from(membershipPermissions)
        .where(eq(membershipPermissions.membershipId, membershipId)),
    ]);
    return {
      groupIds: groups.map((g) => g.groupId),
      permissionIds: perms.map((p) => p.permissionId),
    };
  },

  /**
   * Replaces a membership's access wholesale, in one transaction.
   *
   * Delete-then-insert rather than a diff: the PUT body IS the desired state, so computing a
   * minimal patch would be more code for the same result, and a half-applied change (groups
   * replaced, inline grants not yet) would be briefly visible to a concurrent resolve.
   */
  replaceMembershipAccess: async (
    membershipId: string,
    groupIds: string[],
    permissionIds: string[],
  ): Promise<void> =>
    db.transaction(async (tx) => {
      await tx.orm
        .delete(membershipGroups)
        .where(eq(membershipGroups.membershipId, membershipId));
      await tx.orm
        .delete(membershipPermissions)
        .where(eq(membershipPermissions.membershipId, membershipId));

      if (groupIds.length > 0) {
        await tx.orm
          .insert(membershipGroups)
          .values(groupIds.map((groupId) => ({ membershipId, groupId })));
      }
      if (permissionIds.length > 0) {
        await tx.orm
          .insert(membershipPermissions)
          .values(permissionIds.map((permissionId) => ({ membershipId, permissionId })));
      }
    }),

  /**
   * Resolves group/permission ids to the ones that actually exist AND are usable by this org
   * on this portal. The service compares counts to reject an unknown id rather than silently
   * dropping it — an owner who ticks something that has since been deleted must be told.
   */
  filterAssignableGroupIds: async (
    groupIds: string[],
    orgId: string,
    portalType: OrgFace,
  ): Promise<string[]> => {
    if (groupIds.length === 0) return [];
    const rows = await db.orm
      .select({ id: permissionGroups.id })
      .from(permissionGroups)
      .where(
        and(
          inArray(permissionGroups.id, groupIds),
          eq(permissionGroups.portalType, portalType),
          or(isNull(permissionGroups.orgId), eq(permissionGroups.orgId, orgId)),
        ),
      );
    return rows.map((r) => r.id);
  },

  filterExistingPermissionIds: async (
    permissionIds: string[],
    portalType: OrgFace,
  ): Promise<string[]> => {
    if (permissionIds.length === 0) return [];
    const rows = await db.orm
      .select({ id: permissions.id })
      .from(permissions)
      .where(
        and(
          inArray(permissions.id, permissionIds),
          eq(permissions.portalType, portalType),
        ),
      );
    return rows.map((r) => r.id);
  },

  /** The system `standard-access` group for a portal — the default when nothing was picked. */
  findStandardAccessGroupId: async (
    key: string,
    portalType: OrgFace,
  ): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ id: permissionGroups.id })
      .from(permissionGroups)
      .where(
        and(
          eq(permissionGroups.key, key),
          eq(permissionGroups.portalType, portalType),
          isNull(permissionGroups.orgId),
        ),
      )
      .limit(1);
    return rows[0]?.id;
  },

  /**
   * The distinct role names on an (org, portal), for the invite dialog's suggestions: the names
   * members hold, plus every role template's name — a template nobody holds yet still has to be
   * pickable, or it could never be handed out by name. `owner` is excluded: it is not a name an
   * owner may type, so offering it would suggest otherwise.
   */
  listRoleNamesInUse: async (
    orgId: string,
    portalType: PortalType,
    ownerRole: string,
  ): Promise<string[]> => {
    const memberRoles = db.orm
      .select({ role: memberships.role })
      .from(memberships)
      .where(
        and(
          eq(memberships.orgId, orgId),
          eq(memberships.portalType, portalType),
          notIlike(memberships.role, exactPattern(ownerRole)),
        ),
      );
    const templateNames = db.orm
      .select({ role: permissionGroups.name })
      .from(permissionGroups)
      .where(
        and(
          eq(permissionGroups.orgId, orgId),
          eq(permissionGroups.portalType, portalType),
          notIlike(permissionGroups.name, exactPattern(ownerRole)),
        ),
      );
    // `UNION` de-duplicates, so a name both worn and templated appears once. Drizzle renders a
    // column in a union's ORDER BY as its bare name, so this sorts the output column `role`.
    const rows = await union(memberRoles, templateNames).orderBy(asc(memberships.role));
    return rows.map((r) => r.role);
  },

  /** Count of memberships holding a group — lets a delete explain what it would affect. */
  countMembershipsWithGroup: async (groupId: string): Promise<number> => {
    const rows = await db.orm
      .select({ count: count() })
      .from(membershipGroups)
      .where(eq(membershipGroups.groupId, groupId));
    return rows[0]?.count ?? 0;
  },

  /**
   * This org's custom groups on one portal — its role templates. Never a system group and never
   * another org's: both halves of the `and` are the tenant boundary for the template routes.
   */
  listCustomGroups: async (orgId: string, portalType: OrgFace): Promise<GroupRow[]> =>
    db.orm
      .select(GROUP_FIELDS)
      .from(permissionGroups)
      .where(
        and(
          eq(permissionGroups.portalType, portalType),
          eq(permissionGroups.orgId, orgId),
        ),
      )
      .orderBy(asc(permissionGroups.name)),

  /** One of this org's custom groups, or undefined — system and foreign groups read as missing. */
  findCustomGroup: async (
    orgId: string,
    portalType: OrgFace,
    groupId: string,
  ): Promise<GroupRow | undefined> => {
    const rows = await db.orm
      .select(GROUP_FIELDS)
      .from(permissionGroups)
      .where(
        and(
          eq(permissionGroups.id, groupId),
          eq(permissionGroups.portalType, portalType),
          eq(permissionGroups.orgId, orgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * Whether another of this org's templates already carries `name`, case-insensitively.
   *
   * The key's unique index catches most clashes, but not all: a name with nothing sluggable in
   * it gets a random key, so names are compared as well — two templates that read the same
   * would be one role label pointing at two access sets.
   */
  isCustomGroupNameTaken: async (
    orgId: string,
    portalType: OrgFace,
    name: string,
    exceptGroupId?: string,
  ): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: permissionGroups.id })
      .from(permissionGroups)
      .where(
        and(
          eq(permissionGroups.portalType, portalType),
          eq(permissionGroups.orgId, orgId),
          ilike(permissionGroups.name, exactPattern(name)),
          exceptGroupId ? ne(permissionGroups.id, exceptGroupId) : undefined,
        ),
      )
      .limit(1);
    return rows.length > 0;
  },

  /**
   * Whether `targetGroupId` is reachable from any of `fromGroupIds` (or is one of them).
   *
   * Asked before making `fromGroupIds` children of the target: if the target already sits below
   * one of them, the new edge closes a cycle. The resolver and the tree builder both survive a
   * cycle, but the template would then contain itself, and what it grants would depend on where
   * you entered the loop.
   */
  reachesGroup: async (
    fromGroupIds: string[],
    targetGroupId: string,
  ): Promise<boolean> => {
    if (fromGroupIds.length === 0) return false;
    const reachable = await walk(fromGroupIds, childGroupsOf(db));
    return reachable.has(targetGroupId);
  },

  /**
   * Creates an org-owned group with its ticked children and permissions, in one transaction so
   * a template never exists half-filled. `key_taken` is the `(key, portal, org)` unique index
   * firing — another template already slugs to the same key.
   */
  createCustomGroup: async (
    input: CreateCustomGroupInput,
  ): Promise<CreateCustomGroupOutcome> => {
    try {
      return await db.transaction(async (tx) => {
        const [row] = await tx.orm
          .insert(permissionGroups)
          .values({
            key: input.key,
            name: input.name,
            description: input.description,
            orgId: input.orgId,
            portalType: input.portalType,
          })
          .returning({ id: permissionGroups.id });
        if (!row) throw new Error('permission group insert returned no row');
        await writeGroupContents(tx, row.id, input.groupIds, input.permissionIds);
        return { id: row.id };
      });
    } catch (err) {
      if (pgErrorOf(err)?.code === UNIQUE_VIOLATION) return { reason: 'key_taken' };
      throw err;
    }
  },

  /**
   * Renames and/or replaces a custom group's contents. `contents` undefined leaves them alone;
   * defined, it is the full new set (delete-then-insert, as for a member's access).
   *
   * A rename carries the role label along for members who hold this template AND still wear its
   * old name — the template gave them that name, so leaving it behind would show a label that
   * matches nothing in the picker. Anyone renamed by hand since is left alone, and `owner` is
   * never touched.
   */
  updateCustomGroup: async (
    groupId: string,
    input: UpdateCustomGroupInput,
  ): Promise<UpdateCustomGroupOutcome> => {
    try {
      return await db.transaction(async (tx) => {
        const set: CustomGroupChanges = {};
        if (input.name) {
          set.name = input.name.to;
          set.key = input.name.key;
        }
        if (input.description !== undefined) set.description = input.description;
        if (Object.keys(set).length > 0) {
          await tx.orm
            .update(permissionGroups)
            .set(set)
            .where(eq(permissionGroups.id, groupId));
        }

        if (input.name && input.name.from !== input.name.to) {
          await tx.orm
            .update(memberships)
            .set({ role: input.name.to, updatedAt: new Date() })
            .where(
              and(
                eq(memberships.role, input.name.from),
                notIlike(memberships.role, exactPattern(input.ownerRole)),
                inArray(
                  memberships.id,
                  tx.orm
                    .select({ id: membershipGroups.membershipId })
                    .from(membershipGroups)
                    .where(eq(membershipGroups.groupId, groupId)),
                ),
              ),
            );
        }

        if (input.contents) {
          await tx.orm
            .delete(permissionGroupChildren)
            .where(eq(permissionGroupChildren.parentGroupId, groupId));
          await tx.orm
            .delete(permissionGroupPermissions)
            .where(eq(permissionGroupPermissions.groupId, groupId));
          await writeGroupContents(
            tx,
            groupId,
            input.contents.groupIds,
            input.contents.permissionIds,
          );
        }
        return { ok: true as const };
      });
    } catch (err) {
      if (pgErrorOf(err)?.code === UNIQUE_VIOLATION) return { reason: 'key_taken' };
      throw err;
    }
  },

  /**
   * Deletes one of this org's custom groups, unless a membership holds it.
   *
   * The count and the delete share a transaction with the group row locked `FOR UPDATE`: an
   * assignment inserting a `membership_groups` row takes a key-share lock on the same row
   * through its foreign key, so the two serialize. Without the lock an assignment landing
   * between count and delete would be cascaded away — someone silently losing their access.
   *
   * The `orgId` filter is what makes a system group (NULL) undeletable here.
   */
  deleteCustomGroup: async (
    orgId: string,
    portalType: OrgFace,
    groupId: string,
  ): Promise<DeleteCustomGroupOutcome> =>
    db.transaction(async (tx) => {
      const locked = await tx.orm
        .select({ id: permissionGroups.id })
        .from(permissionGroups)
        .where(
          and(
            eq(permissionGroups.id, groupId),
            eq(permissionGroups.orgId, orgId),
            eq(permissionGroups.portalType, portalType),
          ),
        )
        .for('update');
      if (locked.length === 0) return { reason: 'not_found' as const };

      const [counted] = await tx.orm
        .select({ count: count() })
        .from(membershipGroups)
        .where(eq(membershipGroups.groupId, groupId));
      const holders = counted?.count ?? 0;
      if (holders > 0) return { reason: 'in_use' as const, count: holders };

      await tx.orm
        .delete(permissionGroups)
        .where(and(eq(permissionGroups.id, groupId), eq(permissionGroups.orgId, orgId)));
      return { ok: true as const };
    }),

  /**
   * Makes a role template a member's whole access, and its name their role label, together.
   *
   * One transaction, so the label and the access can't disagree. The role update is guarded on
   * `lower(role) <> owner` in the same statement rather than trusted from an earlier read: an
   * ownership transfer landing between the service's check and this write would otherwise have
   * the new owner renamed out of ownership, leaving the org with none. `false` means that race
   * was lost and nothing was written.
   */
  assignGroupAsRole: async (
    membershipId: string,
    groupId: string,
    role: string,
    ownerRole: string,
  ): Promise<boolean> =>
    db.transaction(async (tx) => {
      const updated = await tx.orm
        .update(memberships)
        .set({ role, updatedAt: new Date() })
        .where(
          and(
            eq(memberships.id, membershipId),
            notIlike(memberships.role, exactPattern(ownerRole)),
          ),
        )
        .returning({ id: memberships.id });
      if (updated.length === 0) return false;

      await tx.orm
        .delete(membershipGroups)
        .where(eq(membershipGroups.membershipId, membershipId));
      await tx.orm
        .delete(membershipPermissions)
        .where(eq(membershipPermissions.membershipId, membershipId));
      await tx.orm.insert(membershipGroups).values({ membershipId, groupId });
      return true;
    }),
});

/**
 * Writes a group's direct contents: ticked groups as hierarchy edges, ticked permissions as
 * direct holdings. Roots only — nothing is expanded, so a template that includes a system group
 * follows that group when a release changes it.
 */
const writeGroupContents = async (
  tx: DbClient,
  groupId: string,
  childGroupIds: string[],
  permissionIds: string[],
): Promise<void> => {
  if (childGroupIds.length > 0) {
    await tx.orm
      .insert(permissionGroupChildren)
      .values(
        childGroupIds.map((childGroupId) => ({ parentGroupId: groupId, childGroupId })),
      );
  }
  if (permissionIds.length > 0) {
    await tx.orm
      .insert(permissionGroupPermissions)
      .values(permissionIds.map((permissionId) => ({ groupId, permissionId })));
  }
};
