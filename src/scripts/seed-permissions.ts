import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { permissionSeed } from '../features/permissions/seed/permission-seed.js';
import type { PermissionSeed } from '../features/permissions/permissions.types.js';

/**
 * CLI: load the system permission catalogue into the permission tables.
 *   npm run db:seed-permissions
 *
 * The catalogue (permissions, system groups, the group hierarchy, group contents and
 * permission dependencies) is source, not data an operator maintains: it lives in
 * `permission-seed.json` and is validated at import — so by the time this runs, the rows are
 * known to be coherent (no cycles, no dangling ids, nothing crossing portals).
 *
 * Idempotent, and safe to run on every deploy: every row upserts by its stable id, and system
 * rows that have LEFT the file are deleted, so removing a permission from the catalogue
 * actually revokes it rather than leaving an orphan nobody maintains.
 *
 * The one thing it must never touch is an org's own data. Custom groups (`org_id IS NOT NULL`)
 * and the group/permission choices owners made on them are theirs; the deletes below are all
 * scoped to system rows for exactly that reason.
 *
 * Raw `pg` on purpose, matching migrate.ts and the other seeds: a data load must not depend on
 * the ORM it may outlive, and set-based `unnest` upserts are clearer as SQL than as a builder.
 */

/** Upserts every permission, then every system group. */
const UPSERT_PERMISSIONS_SQL = `
  INSERT INTO permissions (id, key, resource, action, portal_type, description)
  SELECT * FROM unnest(
    $1::text[], $2::text[], $3::text[], $4::text[], $5::portal_type[], $6::text[]
  )
  ON CONFLICT (id) DO UPDATE SET
    key         = EXCLUDED.key,
    resource    = EXCLUDED.resource,
    action      = EXCLUDED.action,
    portal_type = EXCLUDED.portal_type,
    description = EXCLUDED.description
`;

const UPSERT_GROUPS_SQL = `
  INSERT INTO permission_groups (id, key, name, portal_type, org_id, description)
  SELECT id, key, name, portal_type, NULL, description
  FROM unnest($1::text[], $2::text[], $3::text[], $4::portal_type[], $5::text[])
    AS s(id, key, name, portal_type, description)
  ON CONFLICT (id) DO UPDATE SET
    key         = EXCLUDED.key,
    name        = EXCLUDED.name,
    portal_type = EXCLUDED.portal_type,
    description = EXCLUDED.description
`;

/**
 * The link tables carry no columns beyond their composite primary key, so an existing row
 * needs no update — `DO NOTHING` is the whole upsert.
 */
const INSERT_GROUP_CHILDREN_SQL = `
  INSERT INTO permission_group_children (parent_group_id, child_group_id)
  SELECT * FROM unnest($1::text[], $2::text[])
  ON CONFLICT DO NOTHING
`;

const INSERT_GROUP_PERMISSIONS_SQL = `
  INSERT INTO permission_group_permissions (group_id, permission_id)
  SELECT * FROM unnest($1::text[], $2::text[])
  ON CONFLICT DO NOTHING
`;

const INSERT_DEPENDENCIES_SQL = `
  INSERT INTO permission_dependencies (permission_id, depends_on_permission_id)
  SELECT * FROM unnest($1::text[], $2::text[])
  ON CONFLICT DO NOTHING
`;

/**
 * Stale-row deletes. Each pairs the live table against the file's rows (passed as two parallel
 * arrays and zipped back with `unnest`) and removes what the file no longer lists.
 *
 * The hierarchy and group-contents deletes are restricted to SYSTEM parents/groups: a custom
 * group may legitimately include a system group or hold system permissions, and those rows
 * belong to the org, not to this file.
 */
const DELETE_STALE_GROUP_CHILDREN_SQL = `
  DELETE FROM permission_group_children pgc
  USING permission_groups parent
  WHERE parent.id = pgc.parent_group_id
    AND parent.org_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM unnest($1::text[], $2::text[]) AS keep(parent_id, child_id)
      WHERE keep.parent_id = pgc.parent_group_id AND keep.child_id = pgc.child_group_id
    )
`;

const DELETE_STALE_GROUP_PERMISSIONS_SQL = `
  DELETE FROM permission_group_permissions pgp
  USING permission_groups grp
  WHERE grp.id = pgp.group_id
    AND grp.org_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM unnest($1::text[], $2::text[]) AS keep(group_id, permission_id)
      WHERE keep.group_id = pgp.group_id AND keep.permission_id = pgp.permission_id
    )
`;

// Dependencies are a property of the permissions themselves, and every permission is a system
// row — there is no org-owned dependency to protect here.
const DELETE_STALE_DEPENDENCIES_SQL = `
  DELETE FROM permission_dependencies pd
  WHERE NOT EXISTS (
    SELECT 1 FROM unnest($1::text[], $2::text[]) AS keep(permission_id, depends_on_id)
    WHERE keep.permission_id = pd.permission_id
      AND keep.depends_on_id = pd.depends_on_permission_id
  )
`;

/**
 * Dropping a permission cascades into `membership_permissions`, and dropping a system group
 * cascades into `membership_groups` — which is the point: a capability that no longer exists
 * must stop being granted. Both are the deliberate consequence of removing a row from the
 * catalogue, so the counts are logged.
 */
const DELETE_STALE_PERMISSIONS_SQL = `
  DELETE FROM permissions WHERE id <> ALL($1::text[])
`;

const DELETE_STALE_GROUPS_SQL = `
  DELETE FROM permission_groups WHERE org_id IS NULL AND id <> ALL($1::text[])
`;

/** Column-major view of the seed: every statement above binds parallel arrays, not row tuples. */
const columns = (seed: PermissionSeed) => ({
  permissions: {
    ids: seed.permissions.map((p) => p.id),
    keys: seed.permissions.map((p) => p.key),
    resources: seed.permissions.map((p) => p.resource),
    actions: seed.permissions.map((p) => p.action),
    portalTypes: seed.permissions.map((p) => p.portalType),
    descriptions: seed.permissions.map((p) => p.description),
  },
  groups: {
    ids: seed.permissionGroups.map((g) => g.id),
    keys: seed.permissionGroups.map((g) => g.key),
    names: seed.permissionGroups.map((g) => g.name),
    portalTypes: seed.permissionGroups.map((g) => g.portalType),
    descriptions: seed.permissionGroups.map((g) => g.description),
  },
  groupChildren: {
    parentIds: seed.permissionGroupChildren.map((c) => c.parentGroupId),
    childIds: seed.permissionGroupChildren.map((c) => c.childGroupId),
  },
  groupPermissions: {
    groupIds: seed.permissionGroupPermissions.map((gp) => gp.groupId),
    permissionIds: seed.permissionGroupPermissions.map((gp) => gp.permissionId),
  },
  dependencies: {
    permissionIds: seed.permissionDependencies.map((d) => d.permissionId),
    dependsOnIds: seed.permissionDependencies.map((d) => d.dependsOnPermissionId),
  },
});

async function main(): Promise<void> {
  const seed = permissionSeed;
  const c = columns(seed);

  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  const client = await pool.connect();
  try {
    // One transaction for the whole catalogue. A half-applied seed is the worst outcome
    // available: permissions present but their group links missing reads, to the resolver, as
    // "nobody has this access" — a silent outage rather than a failed deploy.
    await client.query('BEGIN');

    // Parents before links, and every insert before any delete. Upserting first means a
    // permission whose id was renamed while keeping its key collides with the
    // (key, portal_type) unique index and aborts the transaction — which is what we want: an
    // id rename silently re-grants nothing and instead needs a deliberate migration. Deleting
    // first would have quietly cascaded away every membership's grant of it.
    await client.query(UPSERT_PERMISSIONS_SQL, [
      c.permissions.ids,
      c.permissions.keys,
      c.permissions.resources,
      c.permissions.actions,
      c.permissions.portalTypes,
      c.permissions.descriptions,
    ]);
    await client.query(UPSERT_GROUPS_SQL, [
      c.groups.ids,
      c.groups.keys,
      c.groups.names,
      c.groups.portalTypes,
      c.groups.descriptions,
    ]);
    await client.query(INSERT_GROUP_CHILDREN_SQL, [
      c.groupChildren.parentIds,
      c.groupChildren.childIds,
    ]);
    await client.query(INSERT_GROUP_PERMISSIONS_SQL, [
      c.groupPermissions.groupIds,
      c.groupPermissions.permissionIds,
    ]);
    await client.query(INSERT_DEPENDENCIES_SQL, [
      c.dependencies.permissionIds,
      c.dependencies.dependsOnIds,
    ]);

    const removed = {
      groupChildren:
        (
          await client.query(DELETE_STALE_GROUP_CHILDREN_SQL, [
            c.groupChildren.parentIds,
            c.groupChildren.childIds,
          ])
        ).rowCount ?? 0,
      groupPermissions:
        (
          await client.query(DELETE_STALE_GROUP_PERMISSIONS_SQL, [
            c.groupPermissions.groupIds,
            c.groupPermissions.permissionIds,
          ])
        ).rowCount ?? 0,
      dependencies:
        (
          await client.query(DELETE_STALE_DEPENDENCIES_SQL, [
            c.dependencies.permissionIds,
            c.dependencies.dependsOnIds,
          ])
        ).rowCount ?? 0,
      permissions:
        (await client.query(DELETE_STALE_PERMISSIONS_SQL, [c.permissions.ids]))
          .rowCount ?? 0,
      groups: (await client.query(DELETE_STALE_GROUPS_SQL, [c.groups.ids])).rowCount ?? 0,
    };

    await client.query('COMMIT');

    logger.info(
      {
        applied: {
          permissions: seed.permissions.length,
          groups: seed.permissionGroups.length,
          groupChildren: seed.permissionGroupChildren.length,
          groupPermissions: seed.permissionGroupPermissions.length,
          dependencies: seed.permissionDependencies.length,
        },
        removed,
      },
      'Permission catalogue seeded',
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'Permission seed failed');
  process.exit(1);
});
