import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import {
  ORG_FACES,
  OWNER_ROLE,
  STANDARD_ACCESS_GROUP_KEY,
} from '../shared/constants/constants.js';

/**
 * CLI: give every existing non-owner membership the access it had before permissions existed.
 *   npm run db:backfill-permissions
 *
 * Before this model, a `member` or `admin` could do everything except the owner-only routes.
 * The seeded `standard-access` group is exactly that set (checked by
 * `npm run validate:permissions`), so granting it keeps today's access unchanged — which is what
 * lets `PERMISSIONS_MODE` move to `shadow` and show no denials for these users.
 *
 * Run AFTER `db:seed-permissions` (the group must exist) and BEFORE moving to `shadow`.
 *
 * Idempotent and conservative: only memberships holding NO groups and NO inline permissions are
 * touched. Anyone an owner has already given access through the editor, or who joined through an
 * invite that carried access, is left alone — overwriting a deliberate choice with the default
 * would silently widen or narrow what they can do. The role text (`member`, `admin`) is kept as
 * the label it now is.
 *
 * Owners are skipped: they bypass every check, so a grant on them would be dead until a demotion
 * brought it to life. Platform memberships are skipped: that face is not permission-resolved.
 *
 * Raw `pg` on purpose, matching the other scripts: a data migration must not depend on the ORM it
 * may outlive, and a single set-based INSERT is clearer as SQL.
 */

const BACKFILL_SQL = `
  INSERT INTO membership_groups (membership_id, group_id)
  SELECT m.id, g.id
  FROM memberships m
  JOIN permission_groups g
    ON g.key = $1 AND g.portal_type = m.portal_type AND g.org_id IS NULL
  WHERE m.portal_type = ANY($2::portal_type[])
    AND lower(m.role) <> $3
    AND NOT EXISTS (SELECT 1 FROM membership_groups mg WHERE mg.membership_id = m.id)
    AND NOT EXISTS (SELECT 1 FROM membership_permissions mp WHERE mp.membership_id = m.id)
  ON CONFLICT DO NOTHING
`;

// Both faces must have the group, or members of the face without one would be skipped silently
// and hit a wall of 403s the day the mode reaches `enforce`.
const MISSING_GROUPS_SQL = `
  SELECT f.face
  FROM unnest($2::portal_type[]) AS f(face)
  WHERE NOT EXISTS (
    SELECT 1 FROM permission_groups g
    WHERE g.key = $1 AND g.portal_type = f.face AND g.org_id IS NULL
  )
`;

async function main(): Promise<void> {
  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  const client = await pool.connect();
  try {
    const faces = [...ORG_FACES];
    const missing = await client.query<{ face: string }>(MISSING_GROUPS_SQL, [
      STANDARD_ACCESS_GROUP_KEY,
      faces,
    ]);
    if (missing.rows.length > 0) {
      throw new Error(
        `No ${STANDARD_ACCESS_GROUP_KEY} group for ${missing.rows
          .map((r) => r.face)
          .join(', ')} — run npm run db:seed-permissions first`,
      );
    }

    await client.query('BEGIN');
    const result = await client.query(BACKFILL_SQL, [
      STANDARD_ACCESS_GROUP_KEY,
      faces,
      OWNER_ROLE,
    ]);
    await client.query('COMMIT');

    logger.info(
      { granted: result.rowCount ?? 0, group: STANDARD_ACCESS_GROUP_KEY },
      'Standard Access backfilled onto existing members',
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
  logger.fatal({ err }, 'Permission backfill failed');
  process.exit(1);
});
