import { readFileSync } from 'node:fs';
import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

/**
 * CLI: load the system permission catalogue from `data/permission-seed.json`.
 *   npx tsx src/scripts/seed-permissions.ts
 *
 * For a new database: migrations create the permission tables empty, and until the catalogue
 * is in them every route behind `checkPermission` answers 403 for everyone but owners.
 *
 * Idempotent: permissions and system groups upsert by their stable id, and the link tables
 * insert with `ON CONFLICT DO NOTHING`, so running it twice changes nothing.
 *
 * Insert-only on purpose. Rows that are in the database but not in the file are left alone:
 * deleting them would cascade into `membership_groups` / `membership_permissions` and silently
 * strip members of access whenever the file is behind the database. Removing a key is the
 * deliberate "Remove a key" SQL in CLAUDE.md, not a side effect of seeding.
 *
 * Org-owned groups (role templates) are never touched: every group in the file is written with
 * `org_id` NULL.
 *
 * Raw `pg` on purpose, matching migrate.ts and the other seeds: a data load must not depend on
 * the ORM it may outlive, and set-based `unnest` upserts are clearer as SQL than as a builder.
 */

const SEED_FILE = new URL('../../data/permission-seed.json', import.meta.url);

type SeedPermission = {
  id: string;
  key: string;
  resource: string;
  action: string;
  portalType: string;
  description: string | null;
};

type SeedGroup = {
  id: string;
  key: string;
  name: string;
  portalType: string;
  description: string | null;
};

type PermissionSeed = {
  permissions: SeedPermission[];
  permissionGroups: SeedGroup[];
  permissionGroupChildren: { parentGroupId: string; childGroupId: string }[];
  permissionGroupPermissions: { groupId: string; permissionId: string }[];
  permissionDependencies: { permissionId: string; dependsOnPermissionId: string }[];
};

const SEED_SECTIONS = [
  'permissions',
  'permissionGroups',
  'permissionGroupChildren',
  'permissionGroupPermissions',
  'permissionDependencies',
] as const;

/**
 * Reads the file and checks it has every section as an array. Row-level coherence (dangling
 * ids, a link crossing portals) is left to the foreign keys: any bad row aborts the transaction
 * below, so a broken file loads nothing rather than half a catalogue.
 */
const loadSeed = (): PermissionSeed => {
  const parsed: unknown = JSON.parse(readFileSync(SEED_FILE, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('permission-seed.json is not a JSON object');
  }
  const missing = SEED_SECTIONS.filter(
    (section) => !Array.isArray((parsed as Record<string, unknown>)[section]),
  );
  if (missing.length > 0) {
    throw new Error(`permission-seed.json is missing sections: ${missing.join(', ')}`);
  }
  return parsed as PermissionSeed;
};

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

async function main(): Promise<void> {
  const seed = loadSeed();

  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  const client = await pool.connect();
  try {
    // One transaction for the whole catalogue. Permissions present but their group links
    // missing reads, to the resolver, as "nobody has this access" — a silent outage rather
    // than a failed seed.
    await client.query('BEGIN');

    // Parents before links, so every foreign key the links point at already exists.
    await client.query(UPSERT_PERMISSIONS_SQL, [
      seed.permissions.map((p) => p.id),
      seed.permissions.map((p) => p.key),
      seed.permissions.map((p) => p.resource),
      seed.permissions.map((p) => p.action),
      seed.permissions.map((p) => p.portalType),
      seed.permissions.map((p) => p.description),
    ]);
    await client.query(UPSERT_GROUPS_SQL, [
      seed.permissionGroups.map((g) => g.id),
      seed.permissionGroups.map((g) => g.key),
      seed.permissionGroups.map((g) => g.name),
      seed.permissionGroups.map((g) => g.portalType),
      seed.permissionGroups.map((g) => g.description),
    ]);
    await client.query(INSERT_GROUP_CHILDREN_SQL, [
      seed.permissionGroupChildren.map((c) => c.parentGroupId),
      seed.permissionGroupChildren.map((c) => c.childGroupId),
    ]);
    await client.query(INSERT_GROUP_PERMISSIONS_SQL, [
      seed.permissionGroupPermissions.map((gp) => gp.groupId),
      seed.permissionGroupPermissions.map((gp) => gp.permissionId),
    ]);
    await client.query(INSERT_DEPENDENCIES_SQL, [
      seed.permissionDependencies.map((d) => d.permissionId),
      seed.permissionDependencies.map((d) => d.dependsOnPermissionId),
    ]);

    await client.query('COMMIT');

    logger.info(
      {
        permissions: seed.permissions.length,
        groups: seed.permissionGroups.length,
        groupChildren: seed.permissionGroupChildren.length,
        groupPermissions: seed.permissionGroupPermissions.length,
        dependencies: seed.permissionDependencies.length,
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
