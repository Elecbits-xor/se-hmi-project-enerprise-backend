import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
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

/** A permission row as the hierarchy view needs it. */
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

/** A member who holds a permission, with what's needed to reach them. */
export interface PermissionHolderRow {
  membershipId: string;
  orgId: string;
  portalType: PortalType;
  email: string;
  fullName: string | null;
}

/**
 * The reverse of RESOLVE_PERMISSIONS_SQL: every ACTIVE member of one (org, portal) whose
 * effective set contains the key — used to work out who to notify. Each stage mirrors a forward
 * stage, walked the other way:
 *  1. `target` — the permission itself, on the portal (the forward query's final filter).
 *  2. `implying` — it, plus every permission that depends on it, transitively: holding one of
 *     those pulls the target in through the forward dependency closure.
 *  3. `granting_groups` — groups holding an implying permission, then every group that
 *     includes one of those (the forward query walks parent → child, so this walks child →
 *     parent). `UNION` terminates on cycles for the same reason as the forward CTE.
 * A member qualifies through a granting group, an inline grant of an implying permission, or by
 * being the owner — owners bypass permission checks entirely (`checkPermission`).
 *
 * Raw SQL for the same reason as the forward query: Drizzle expresses `WITH RECURSIVE` poorly.
 */
const LIST_PERMISSION_HOLDERS_SQL = `
  WITH RECURSIVE target AS (
    SELECT id FROM permissions WHERE key = $3 AND portal_type = $2::portal_type
  ),
  implying AS (
    SELECT id AS permission_id FROM target
    UNION
    SELECT pd.permission_id
    FROM permission_dependencies pd
    JOIN implying i ON i.permission_id = pd.depends_on_permission_id
  ),
  granting_groups AS (
    SELECT pgp.group_id
    FROM permission_group_permissions pgp
    JOIN implying i ON i.permission_id = pgp.permission_id
    UNION
    SELECT pgc.parent_group_id
    FROM permission_group_children pgc
    JOIN granting_groups g ON g.group_id = pgc.child_group_id
  )
  SELECT m.id AS "membershipId", m.org_id AS "orgId", m.portal_type AS "portalType",
         u.email, u.full_name AS "fullName"
  FROM memberships m
  JOIN users u ON u.id = m.user_id
  WHERE m.org_id = $1
    AND m.portal_type = $2::portal_type
    AND u.is_active
    AND (
      m.role = 'owner'
      OR EXISTS (
        SELECT 1 FROM membership_groups mg
        JOIN granting_groups g ON g.group_id = mg.group_id
        WHERE mg.membership_id = m.id
      )
      OR EXISTS (
        SELECT 1 FROM membership_permissions mp
        JOIN implying i ON i.permission_id = mp.permission_id
        WHERE mp.membership_id = m.id
      )
    )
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

  /** Every active member of (org, portal) holding `key`, the owner included — see
   *  LIST_PERMISSION_HOLDERS_SQL. */
  listMembershipsWithPermission: async (
    orgId: string,
    portalType: PortalType,
    key: string,
  ): Promise<PermissionHolderRow[]> =>
    db.query<PermissionHolderRow>(LIST_PERMISSION_HOLDERS_SQL, [orgId, portalType, key]),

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
    const rows = await db.query<{ role: string }>(
      `SELECT role FROM (
         SELECT role FROM memberships
          WHERE org_id = $1 AND portal_type = $2::portal_type AND lower(role) <> $3
         UNION
         SELECT name AS role FROM permission_groups
          WHERE org_id = $1 AND portal_type = $2::portal_type AND lower(name) <> $3
       ) names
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

  /**
   * This org's custom groups on one portal — its role templates. Never a system group and never
   * another org's: both halves of the `and` are the tenant boundary for the template routes.
   */
  listCustomGroups: async (orgId: string, portalType: OrgFace): Promise<GroupRow[]> =>
    db.orm
      .select(groupFields)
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
      .select(groupFields)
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
          sql`lower(${permissionGroups.name}) = lower(${name})`,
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
    const rows = await db.query<{ found: number }>(
      `WITH RECURSIVE reach AS (
         SELECT unnest($1::text[]) AS group_id
         UNION
         SELECT pgc.child_group_id
         FROM permission_group_children pgc
         JOIN reach r ON r.group_id = pgc.parent_group_id
       )
       SELECT 1 AS found FROM reach WHERE group_id = $2 LIMIT 1`,
      [fromGroupIds, targetGroupId],
    );
    return rows.length > 0;
  },

  /**
   * Creates an org-owned group with its ticked children and permissions, in one transaction so
   * a template never exists half-filled. `key_taken` is the `(key, portal, org)` unique index
   * firing — another template already slugs to the same key.
   */
  createCustomGroup: async (input: {
    key: string;
    name: string;
    description: string | null;
    orgId: string;
    portalType: OrgFace;
    groupIds: string[];
    permissionIds: string[];
  }): Promise<{ id: string } | { reason: 'key_taken' }> => {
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
    input: {
      name?: { from: string; to: string; key: string };
      description?: string | null;
      contents?: { groupIds: string[]; permissionIds: string[] };
      ownerRole: string;
    },
  ): Promise<{ ok: true } | { reason: 'key_taken' }> => {
    try {
      return await db.transaction(async (tx) => {
        const set: { name?: string; key?: string; description?: string | null } = {};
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
          await tx.query(
            `UPDATE memberships SET role = $1, updated_at = now()
              WHERE role = $2 AND lower(role) <> $3
                AND id IN (SELECT membership_id FROM membership_groups WHERE group_id = $4)`,
            [input.name.to, input.name.from, input.ownerRole, groupId],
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
   * The `org_id = $2` filter is what makes a system group (NULL) undeletable here.
   */
  deleteCustomGroup: async (
    orgId: string,
    portalType: OrgFace,
    groupId: string,
  ): Promise<
    { ok: true } | { reason: 'not_found' } | { reason: 'in_use'; count: number }
  > =>
    db.transaction(async (tx) => {
      const locked = await tx.query<{ id: string }>(
        `SELECT id FROM permission_groups
          WHERE id = $1 AND org_id = $2 AND portal_type = $3::portal_type
          FOR UPDATE`,
        [groupId, orgId, portalType],
      );
      if (locked.length === 0) return { reason: 'not_found' as const };

      const [counted] = await tx.orm
        .select({ count: sql<number>`count(*)::int` })
        .from(membershipGroups)
        .where(eq(membershipGroups.groupId, groupId));
      const count = counted?.count ?? 0;
      if (count > 0) return { reason: 'in_use' as const, count };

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
            sql`lower(${memberships.role}) <> ${ownerRole}`,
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

/** The group columns every read above selects, as `GroupRow`. */
const groupFields = {
  id: permissionGroups.id,
  key: permissionGroups.key,
  name: permissionGroups.name,
  orgId: permissionGroups.orgId,
  description: permissionGroups.description,
};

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

export type PermissionsRepository = ReturnType<typeof createPermissionsRepository>;
