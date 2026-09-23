import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { DEFAULT_CHECKLISTS } from '../features/iqc/iqc.seed.js';

/**
 * CLI: publish the current seed checklists into orgs that were seeded before they changed.
 *   npm run db:publish-iqc-checklists -- --apply     (omit --apply for a dry run)
 *
 * The seed only runs on an org's FIRST touch, so editing `iqc.seed.ts` changes what NEW orgs get
 * and nothing else. Every org already using IQC keeps the sheet it was created with.
 *
 * Publishing rather than rewriting is deliberate, and is what the version column is for: a
 * published checklist is the record an inspection was answered against, and editing its rows in
 * place would silently restate history — a task filed against eleven checks would start claiming
 * it answered nine. Task generation picks the highest ACTIVE version per material kind, so a new
 * version reaches the next inspection on its own while filed ones keep pointing at theirs.
 *
 * Idempotent: an org already holding the version code is skipped, so a second run is a no-op.
 *
 * Raw `pg` on purpose, matching the other scripts: a data migration must not depend on the ORM it
 * may outlive.
 */

/** Orgs with IQC already set up. An org never touched has nothing to bring forward. */
const ORGS_SQL = `SELECT DISTINCT org_id FROM iqc_checklists`;

const EXISTS_SQL = `SELECT 1 FROM iqc_checklists WHERE org_id = $1 AND version_code = $2`;

const AQL_SQL = `SELECT id FROM iqc_aql_plans WHERE org_id = $1 AND code = 'AQL-GEN-II' LIMIT 1`;

const INSERT_SQL = `
  INSERT INTO iqc_checklists
    (org_id, code, name, material_kind, inspection_method, aql_plan_id,
     version, version_code, items, item_count, is_active)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, true)
  ON CONFLICT DO NOTHING
`;

async function main(): Promise<void> {
  const isApply = process.argv.includes('--apply');
  const pool = new pg.Pool({ connectionString: env.databaseUrl, ssl: env.ssl });
  const client = await pool.connect();

  try {
    const { rows: orgs } = await client.query<{ org_id: string }>(ORGS_SQL);
    let planned = 0;

    if (isApply) await client.query('BEGIN');

    for (const { org_id: orgId } of orgs) {
      const aqlPlanId =
        (await client.query<{ id: string }>(AQL_SQL, [orgId])).rows[0]?.id ?? null;

      for (const checklist of DEFAULT_CHECKLISTS) {
        const already = await client.query(EXISTS_SQL, [orgId, checklist.versionCode]);
        if ((already.rowCount ?? 0) > 0) continue;

        planned += 1;
        logger.info(
          { orgId, versionCode: checklist.versionCode, items: checklist.itemCount },
          isApply ? 'publishing checklist version' : 'would publish checklist version',
        );

        if (!isApply) continue;
        await client.query(INSERT_SQL, [
          orgId,
          checklist.code,
          checklist.name,
          checklist.materialKind,
          checklist.inspectionMethod,
          checklist.materialKind === 'component' ? aqlPlanId : null,
          checklist.version,
          checklist.versionCode,
          JSON.stringify(checklist.items),
          checklist.itemCount,
        ]);
      }
    }

    if (!isApply) {
      logger.info(
        { orgs: orgs.length, wouldPublish: planned },
        'dry run — re-run with --apply',
      );
      return;
    }

    await client.query('COMMIT');
    logger.info(
      { orgs: orgs.length, published: planned },
      'checklist versions published',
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
  logger.fatal({ err }, 'Checklist publish failed');
  process.exit(1);
});
