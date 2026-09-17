import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  membershipGroups,
  membershipPermissions,
  permissionDependencies,
  permissionGroupChildren,
  permissionGroupPermissions,
  permissionGroups,
  permissions,
} from '../../db/schema/index.js';
import type { OrgFace, PortalType } from '../../shared/constants/constants.js';

/**
 * Permission data access — the only place the resolution SQL lives.
 *
 * Resolution is one recursive CTE rather than several round trips, because the answer has to
 * be a single consistent snapshot: reading groups, then their children, then dependencies as
 * separate queries would let a concurrent access edit land between them and produce a set that
 * never existed. It is also on the hot path of every gated request.
 */

/** A permission row as the hierarchy and effective-permission views need it. */
export interface PermissionDetailRow {
  id: string;
  key: string;
  resource: string;
  action: string;
  description: string | null;
}

/** A group row plus its scope — `orgId === null` is a system group every org sees. */
export interface GroupRow {
  id: string;
  key: string;
  name: string;
  orgId: string | null;
  description: string | null;
}

/** Why a membership holds a permission — the answer to "why does this user have access?". */
export interface PermissionSourceRow {
  permissionId: string;
  key: string;
  /** `direct` is an inline grant, `group` came from a (possibly nested) group, `dependency`
   *  was implied by another permission the membership holds. */
  source: 'direct' | 'group' | 'dependency';
  /** The group it came through, when `source` is `group`. */
  viaGroupId: string | null;
  viaGroupName: string | null;
  /** The permission that pulled it in, when `source` is `dependency`. */
  viaPermissionId: string | null;
}

/**
 * The resolution CTE, shared by every read that needs a membership's effective set.
 *
 * Three stages, in order, because each feeds the next:
 *  1. `reachable_groups` — every group the membership holds, then transitively every group
 *     those include. `UNION` (not `UNION ALL`) is what makes this terminate: a cycle in the
 *     hierarchy re-visits a group that is already in the result and adds nothing, so the
 *     recursion stops instead of looping. The seed validator rejects cycles too, but this
 *     must hold for custom groups an owner builds through the API.
 *  2. `granted` — the permissions those groups hold directly, plus the membership's inline
 *     grants.
 *  3. `closed` — the dependency closure: anything a granted permission cannot work without,
 *     recursively, since a dependency may itself depend on something.
 *
 * Kept as raw SQL through `db.query` rather than assembled with the query builder: Drizzle
 * expresses `WITH RECURSIVE` awkwardly, and this is the one query in the codebase whose exact
 * shape matters most for correctness and for reading the plan.
 */
const RESOLVE_PERMISSIONS_SQL = `
  WITH RECURSIVE reachable_groups AS (
    SELECT group_id FROM membership_groups WHERE membership_id = $1
    UNION
    SELECT pgc.child_group_id
    FROM permission_group_children pgc
    JOIN reachable_groups rg ON rg.group_id = pgc.parent_group_id
  ),
  granted AS (
    SELECT pgp.permission_id
    FROM permission_group_permissions pgp
    JOIN reachable_groups rg ON rg.group_id = pgp.group_id
    UNION
    SELECT permission_id FROM membership_permissions WHERE membership_id = $1
  ),
  closed AS (
    SELECT permission_id FROM granted
    UNION
    SELECT pd.depends_on_permission_id
    FROM permission_dependencies pd
    JOIN closed c ON c.permission_id = pd.permission_id
  )
  SELECT p.key
  FROM closed c
  JOIN permissions p ON p.id = c.permission_id
  -- The membership's own portal, so a stale grant pointing at the other face's permission
  -- (possible if an org's face changed after the grant) can never widen access here.
  WHERE p.portal_type = $2::portal_type
`;

/**
 * The same closure, but reporting WHERE each permission came from, for the
 * effective-permissions view an owner reads when auditing someone's access.
 *
 * Deliberately a second query rather than a widened first one: attribution needs the
 * recursion to carry provenance columns, which makes the `UNION` dedupe per-source instead of
 * per-permission — correct here (one permission legitimately has several reasons) but wrong
 * for the gate, which only asks whether the key is present at all.
 */
const RESOLVE_SOURCES_SQL = `
  WITH RECURSIVE reachable_groups AS (
    SELECT group_id, group_id AS root_group_id FROM membership_groups WHERE membership_id = $1
    UNION
    SELECT pgc.child_group_id, rg.root_group_id
    FROM permission_group_children pgc
    JOIN reachable_groups rg ON rg.group_id = pgc.parent_group_id
  ),
  granted AS (
    SELECT pgp.permission_id, 'group'::text AS source, rg.root_group_id AS via_group_id,
           NULL::text AS via_permission_id
    FROM permission_group_permissions pgp
    JOIN reachable_groups rg ON rg.group_id = pgp.group_id
    UNION
    SELECT permission_id, 'direct'::text, NULL::text, NULL::text
    FROM membership_permissions WHERE membership_id = $1
  ),
  closed AS (
    SELECT permission_id, source, via_group_id, via_permission_id FROM granted
    UNION
    SELECT pd.depends_on_permission_id, 'dependency'::text, NULL::text, c.permission_id
    FROM permission_dependencies pd
    JOIN closed c ON c.permission_id = pd.permission_id
  )
  SELECT c.permission_id      AS "permissionId",
         p.key                AS "key",
         c.source             AS "source",
         c.via_group_id       AS "viaGroupId",
         g.name               AS "viaGroupName",
         c.via_permission_id  AS "viaPermissionId"
  FROM closed c
  JOIN permissions p ON p.id = c.permission_id
  LEFT JOIN permission_groups g ON g.id = c.via_group_id
  WHERE p.portal_type = $2::portal_type
  ORDER BY p.key, c.source
`;

export const createPermissionsRepository = (db: DbClient) => ({
  /**
   * The membership's effective permission KEYS. The gate's only read, so it returns the
   * narrowest possible thing — a key list, no rows, no joins the caller must interpret.
   */
  resolveKeys: async (
    membershipId: string,
    portalType: PortalType,
  ): Promise<string[]> => {
    const rows = await db.query<{ key: string }>(RESOLVE_PERMISSIONS_SQL, [
      membershipId,
      portalType,
    ]);
    return rows.map((r) => r.key);
  },

  /** The same set, with each permission's provenance. Owner-facing audit view. */
  resolveSources: async (
    membershipId: string,
    portalType: PortalType,
  ): Promise<PermissionSourceRow[]> =>
    db.query<PermissionSourceRow>(RESOLVE_SOURCES_SQL, [membershipId, portalType]),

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
  listGroupChildren: async (
    groupIds: string[],
  ): Promise<{ parentGroupId: string; childGroupId: string }[]> => {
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
  listGroupPermissions: async (
    groupIds: string[],
  ): Promise<{ groupId: string; permissionId: string }[]> => {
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
  listDependencies: async (
    portalType: OrgFace,
  ): Promise<{ permissionId: string; dependsOnPermissionId: string }[]> =>
    db.orm
      .select({
        permissionId: permissionDependencies.permissionId,
        dependsOnPermissionId: permissionDependencies.dependsOnPermissionId,
      })
      .from(permissionDependencies)
      .innerJoin(permissions, eq(permissions.id, permissionDependencies.permissionId))
      .where(eq(permissions.portalType, portalType)),

  /** A membership's STORED access — what was ticked, not what it resolves to. */
  findMembershipAccess: async (
    membershipId: string,
  ): Promise<{ groupIds: string[]; permissionIds: string[] }> => {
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
   * The distinct role names in use on an (org, portal), for the invite dialog's suggestions.
   * `owner` is excluded: it is not a name an owner may type, so offering it would suggest
   * otherwise.
   */
  listRoleNamesInUse: async (
    orgId: string,
    portalType: PortalType,
    ownerRole: string,
  ): Promise<string[]> => {
    const rows = await db.query<{ role: string }>(
      `SELECT DISTINCT role FROM memberships
        WHERE org_id = $1 AND portal_type = $2::portal_type AND lower(role) <> $3
        ORDER BY role`,
      [orgId, portalType, ownerRole],
    );
    return rows.map((r) => r.role);
  },

  /** Count of memberships holding a group — lets a delete explain what it would affect. */
  countMembershipsWithGroup: async (groupId: string): Promise<number> => {
    const rows = await db.orm
      .select({ count: sql<number>`count(*)::int` })
      .from(membershipGroups)
      .where(eq(membershipGroups.groupId, groupId));
    return rows[0]?.count ?? 0;
  },
});

export type PermissionsRepository = ReturnType<typeof createPermissionsRepository>;
