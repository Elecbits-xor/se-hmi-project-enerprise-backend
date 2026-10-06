import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { DEFAULT_AQL_BRACKETS } from '../features/iqc/iqc.seed.js';

/**
 * CLI: replace the hand-typed brackets of the seeded `AQL-GEN-II` plan with the ISO 2859-1 ones.
 *   npm run db:repair-default-aql-plan -- --apply     (omit --apply for a dry run)
 *
 * The seed only runs on an org's first touch, so every org already using IQC still samples from
 * the table that was labelled level II and matched no level of the standard. This brings those
 * plans onto the generated brackets.
 *
 * ONLY UNTOUCHED PLANS are changed: the row must still hold exactly the original seeded brackets.
 * A plan someone edited is theirs, and is reported rather than overwritten. The version is bumped,
 * the same as an edit through the API.
 *
 * Idempotent: a repaired plan no longer matches the legacy brackets, so a second run is a no-op.
 *
 * Raw `pg` on purpose, matching the other scripts: a data migration must not depend on the ORM it
 * may outlive.
 */

/** Exactly what the old seed wrote, so only plans nobody has edited are matched. */
const LEGACY_BRACKETS = [
  [2, 500, 'A', 13, 0, 1, 1, 2, 1, 2],
  [501, 1200, 'B', 32, 1, 2, 2, 3, 2, 3],
  [1201, 3200, 'C', 50, 1, 2, 3, 4, 3, 4],
  [3201, 10000, 'D', 80, 2, 3, 5, 6, 5, 6],
  [10001, 35000, 'E', 125, 3, 4, 7, 8, 7, 8],
  [35001, 150000, 'F', 200, 5, 6, 10, 11, 10, 11],
].map(([min, max, code, sample, cAc, cRe, mAc, mRe, nAc, nRe]) => ({
  min,
  max,
  code,
  sample,
  cAc,
  cRe,
  mAc,
  mRe,
  nAc,
  nRe,
}));

const PLANS_SQL = `
  SELECT id, org_id, version, brackets = $1::jsonb AS is_legacy,
         brackets = $2::jsonb AS is_current
    FROM iqc_aql_plans
   WHERE code = 'AQL-GEN-II'`;

const UPDATE_SQL = `
  UPDATE iqc_aql_plans
     SET brackets = $2::jsonb, version = version + 1, updated_at = now()
   WHERE id = $1 AND brackets = $3::jsonb`;

async function main(): Promise<void> {
  const isApply = process.argv.includes('--apply');
  const pool = new pg.Pool({ connectionString: env.databaseUrl, ssl: env.ssl });
  const client = await pool.connect();
  const legacy = JSON.stringify(LEGACY_BRACKETS);

  try {
    const { rows: plans } = await client.query<{
      id: string;
      org_id: string;
      version: number;
      is_legacy: boolean;
      is_current: boolean;
    }>(PLANS_SQL, [legacy, JSON.stringify(DEFAULT_AQL_BRACKETS)]);

    if (isApply) await client.query('BEGIN');

    let repaired = 0;
    let alreadyCurrent = 0;
    for (const plan of plans) {
      if (plan.is_current) {
        alreadyCurrent += 1;
        continue;
      }
      if (!plan.is_legacy) {
        logger.warn(
          { orgId: plan.org_id, planId: plan.id, version: plan.version },
          'AQL-GEN-II was edited after seeding; left as is, review it by hand',
        );
        continue;
      }
      repaired += 1;
      logger.info(
        { orgId: plan.org_id, planId: plan.id },
        isApply ? 'repairing AQL-GEN-II brackets' : 'would repair AQL-GEN-II brackets',
      );
      if (isApply) {
        await client.query(UPDATE_SQL, [
          plan.id,
          JSON.stringify(DEFAULT_AQL_BRACKETS),
          legacy,
        ]);
      }
    }

    if (isApply) await client.query('COMMIT');
    logger.info(
      { plans: plans.length, repaired, alreadyCurrent, applied: isApply },
      isApply
        ? 'AQL plan repair applied'
        : 'AQL plan repair dry run (pass --apply to write)',
    );
  } catch (err) {
    if (isApply) await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  logger.fatal({ err }, 'AQL plan repair failed');
  process.exitCode = 1;
});
