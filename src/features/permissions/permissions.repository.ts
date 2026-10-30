import {
  and,
  asc,
  count,
  eq,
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
import { GROUP_FIELDS, QUERY_BATCH_SIZE } from './permissions.constants.js';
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
  EdgeMap,
} from './permissions.types.js';

/**
 * Permission data access — the only place permission queries are built.
 *
 * Every query goes through the Drizzle query builder. Resolution follows the group tree and the
 * dependency graph to any depth. The builder has no `WITH RECURSIVE`, so the tree and dependency
 * links for a face are loaded in one query each (a few hundred rows, the catalogue plus custom
 * templates) and followed in memory by `reachable`. That keeps a resolve at three round trips
 * whatever the depth.
 */

/**
 * `value` as an `ILIKE` pattern that matches it exactly, ignoring case. `ILIKE` reads `%` and `_`
 * as wildcards, so a role or template name containing one is escaped rather than matching more
 * than itself.
 */
const exactPattern = (value: string): string => value.replace(/[\\%_]/g, '\\$&');

/**
 * Runs `query` over `ids` in chunks of `QUERY_BATCH_SIZE`, the chunks in parallel, so an `IN`
 * list stays bounded however many members an org has.
 */
const inBatches = async <T>(
  ids: readonly string[],
  query: (batch: string[]) => Promise<T[]>,
): Promise<T[]> => {
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += QUERY_BATCH_SIZE) {
    batches.push(ids.slice(i, i + QUERY_BATCH_SIZE));
  }
  return (await Promise.all(batches.map(query))).flat();
};

/** Edges as a lookup: each id to the ids one step on from it. */
const toEdgeMap = (edges: readonly (readonly [string, string])[]): EdgeMap => {
  const map = new Map<string, string[]>();
  for (const [from, to] of edges) {
    const next = map.get(from);
    if (next) next.push(to);
    else map.set(from, [to]);
  }
  return map;
};

/**
 * Every id reachable from `start` through `edges`, `start` included. An id is followed once, which
 * is also what stops a cycle from looping: the seed validator rejects cycles, but custom groups an
 * owner builds through the API must not hang a resolve.
 */
const reachable = (start: Iterable<string>, edges: EdgeMap): Set<string> => {
  const seen = new Set(start);
  const pending = [...seen];
  while (pending.length > 0) {
    for (const next of edges.get(pending.pop() as string) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      pending.push(next);
    }
  }
  return seen;
};

/** Every group-tree link whose parent is on the face: system groups and every org's templates. */
const loadGroupTree = (db: DbClient, portalType: PortalType) =>
  db.orm
    .select({
      parentGroupId: permissionGroupChildren.parentGroupId,
      childGroupId: permissionGroupChildren.childGroupId,
    })
    .from(permissionGroupChildren)
    .innerJoin(
      permissionGroups,
      eq(permissionGroups.id, permissionGroupChildren.parentGroupId),
    )
    .where(eq(permissionGroups.portalType, portalType));

/** Every dependency link on the face. */
const loadDependencies = (db: DbClient, portalType: PortalType) =>
  db.orm
    .select({
      permissionId: permissionDependencies.permissionId,
      dependsOnPermissionId: permissionDependencies.dependsOnPermissionId,
    })
    .from(permissionDependencies)
    .innerJoin(permissions, eq(permissions.id, permissionDependencies.permissionId))
    .where(eq(permissions.portalType, portalType));

export const createPermissionsRepository = (db: DbClient) => ({
  /**
   * The membership's effective permission KEYS. The gate's only read, so it returns the
   * narrowest possible thing — a key list, no rows, no joins the caller must interpret.
   *
   *  1. In parallel: the member's groups, the member's inline permissions, the face's group-tree
   *     links and the face's dependency links.
   *  2. In memory: expand the groups through the tree. Then one query for the permissions those
   *     groups hold.
   *  3. In memory: add the inline permissions and everything they all depend on. Then one query
   *     for the keys, on the member's own face only.
   */
  resolveKeys: async (
    membershipId: string,
    portalType: PortalType,
  ): Promise<string[]> => {
    const [heldGroups, inlineGrants, tree, dependencies] = await Promise.all([
      db.orm
        .select({ id: membershipGroups.groupId })
        .from(membershipGroups)
        .where(eq(membershipGroups.membershipId, membershipId)),
      db.orm
        .select({ id: membershipPermissions.permissionId })
        .from(membershipPermissions)
        .where(eq(membershipPermissions.membershipId, membershipId)),
      loadGroupTree(db, portalType),
      loadDependencies(db, portalType),
    ]);

    const groupIds = reachable(
      heldGroups.map((g) => g.id),
      toEdgeMap(tree.map((e) => [e.parentGroupId, e.childGroupId])),
    );
    const groupGrants =
      groupIds.size === 0
        ? []
        : await db.orm
            .select({ id: permissionGroupPermissions.permissionId })
            .from(permissionGroupPermissions)
            .where(inArray(permissionGroupPermissions.groupId, [...groupIds]));

    const permissionIds = reachable(
      [...groupGrants, ...inlineGrants].map((p) => p.id),
      toEdgeMap(dependencies.map((d) => [d.permissionId, d.dependsOnPermissionId])),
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
   * contains the key — used to work out who to notify. Member-first:
   *
   *  1. In parallel: the key's permission id, the org face's memberships, the face's group-tree
   *     links and dependency links. In memory, `implying` = the key's permission plus every
   *     permission that depends on it, since holding any of those pulls the key in.
   *  2. In parallel, batched over the memberships: their users (name, email, active), their
   *     inline permissions that are in `implying`, and their groups. In memory, each member's
   *     groups are expanded down the tree, as `resolveKeys` does.
   *  3. Batched over those groups: the ones holding a permission in `implying`.
   *
   * A member qualifies through such a group, an inline grant of such a permission, or by being
   * the owner — owners bypass permission checks entirely (`checkPermission`), so an unknown key
   * still reaches them.
   */
  listMembershipsWithPermission: async (
    orgId: string,
    portalType: PortalType,
    key: string,
  ): Promise<PermissionHolderRow[]> => {
    const [target, members, tree, dependencies] = await Promise.all([
      db.orm
        .select({ id: permissions.id })
        .from(permissions)
        .where(and(eq(permissions.key, key), eq(permissions.portalType, portalType))),
      db.orm
        .select({
          membershipId: memberships.id,
          orgId: memberships.orgId,
          portalType: memberships.portalType,
          role: memberships.role,
          userId: memberships.userId,
        })
        .from(memberships)
        .where(and(eq(memberships.orgId, orgId), eq(memberships.portalType, portalType))),
      loadGroupTree(db, portalType),
      loadDependencies(db, portalType),
    ]);
    if (members.length === 0) return [];

    const keyPermissionId = target[0]?.id;
    const implying = keyPermissionId
      ? reachable(
          [keyPermissionId],
          toEdgeMap(dependencies.map((d) => [d.dependsOnPermissionId, d.permissionId])),
        )
      : new Set<string>();
    const membershipIds = members.map((m) => m.membershipId);

    const [people, inlineGrants, heldGroups] = await Promise.all([
      inBatches(
        members.map((m) => m.userId),
        (batch) =>
          db.orm
            .select({ id: users.id, email: users.email, fullName: users.fullName })
            .from(users)
            .where(and(inArray(users.id, batch), eq(users.isActive, true))),
      ),
      implying.size === 0
        ? []
        : inBatches(membershipIds, (batch) =>
            db.orm
              .select({ membershipId: membershipPermissions.membershipId })
              .from(membershipPermissions)
              .where(
                and(
                  inArray(membershipPermissions.membershipId, batch),
                  inArray(membershipPermissions.permissionId, [...implying]),
                ),
              ),
          ),
      implying.size === 0
        ? []
        : inBatches(membershipIds, (batch) =>
            db.orm
              .select({
                membershipId: membershipGroups.membershipId,
                groupId: membershipGroups.groupId,
              })
              .from(membershipGroups)
              .where(inArray(membershipGroups.membershipId, batch)),
          ),
    ]);

    // Each member's groups, expanded down the tree.
    const childLinks = toEdgeMap(tree.map((e) => [e.parentGroupId, e.childGroupId]));
    const groupsByMember = new Map<string, Set<string>>();
    for (const [membershipId, held] of toEdgeMap(
      heldGroups.map((h) => [h.membershipId, h.groupId]),
    )) {
      groupsByMember.set(membershipId, reachable(held, childLinks));
    }
    const allGroupIds = [...new Set([...groupsByMember.values()].flatMap((g) => [...g]))];

    const grantingGroups = new Set(
      (allGroupIds.length === 0
        ? []
        : await inBatches(allGroupIds, (batch) =>
            db.orm
              .select({ groupId: permissionGroupPermissions.groupId })
              .from(permissionGroupPermissions)
              .where(
                and(
                  inArray(permissionGroupPermissions.groupId, batch),
                  inArray(permissionGroupPermissions.permissionId, [...implying]),
                ),
              ),
          )
      ).map((g) => g.groupId),
    );

    const personById = new Map(people.map((p) => [p.id, p]));
    const inlineHolders = new Set(inlineGrants.map((g) => g.membershipId));
    const holders: PermissionHolderRow[] = [];
    for (const member of members) {
      const person = personById.get(member.userId);
      if (!person) continue; // inactive user
      const qualifies =
        member.role === OWNER_ROLE ||
        inlineHolders.has(member.membershipId) ||
        [...(groupsByMember.get(member.membershipId) ?? [])].some((g) =>
          grantingGroups.has(g),
        );
      if (!qualifies) continue;
      holders.push({
        membershipId: member.membershipId,
        orgId: member.orgId,
        portalType: member.portalType,
        email: person.email,
        fullName: person.fullName,
      });
    }
    return holders;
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
    portalType: OrgFace,
  ): Promise<boolean> => {
    if (fromGroupIds.length === 0) return false;
    const tree = await loadGroupTree(db, portalType);
    return reachable(
      fromGroupIds,
      toEdgeMap(tree.map((e) => [e.parentGroupId, e.childGroupId])),
    ).has(targetGroupId);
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
