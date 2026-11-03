import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

/**
 * CLI: fill `shipments.box_count` and `shipments.total_weight_kg` from the `packages` jsonb.
 *   npx tsx src/scripts/backfill-shipment-box-count.ts -- --apply   (omit --apply for a dry run)
 *
 * RUN IT BETWEEN THE TWO MIGRATIONS (docs/46, phase 0):
 *   0201 adds the two columns  ->  THIS SCRIPT  ->  B drops `shipments.packages`.
 *
 * Run it before 0201 and the columns do not exist; run it after B and the jsonb it reads from
 * is gone. Both fail loudly rather than quietly doing nothing.
 *
 * TEMPORARY — DELETE THIS FILE AND ITS `db:backfill-shipment-box-count` SCRIPT WITH MIGRATION B.
 * It carries rows written before `box_count` existed. Afterwards there is nothing to find:
 * the column is NOT NULL DEFAULT 1, so every later row already has one, and B removes the jsonb
 * this reads from. A backfill is a migration with a flag, and should have a migration's
 * lifetime — `src/scripts/` already holds fourteen that outlived their reason.
 *
 * WHAT IT WRITES
 *
 *   `box_count`        — `packages->>'count'`, falling back to the LENGTH of `packages->'boxes'`
 *                        where only the array was filled, and leaving the column's `1` where
 *                        neither says anything. The live rows are test data, so a count of one
 *                        where none was stated is acceptable here; it would not be on real
 *                        consignments, which is why the two sources are reported separately.
 *
 *   `total_weight_kg`  — `packages->>'totalWeightKg'`, which 63 of 65 packing lists carry.
 *
 * Per-box dimensions are NOT migrated. Nothing collects them (the dispatch form has no inputs),
 * nothing reads them, and keeping an array nobody fills beside an authoritative total is how the
 * `count` vs `boxes.length` contradiction got here in the first place. What is about to be
 * discarded is REPORTED first, so the loss is seen before it happens.
 *
 * `shipment_type` is not written: every live consignment is domestic, so the column's `national`
 * default is a fact rather than a guess. `transport_mode` stays null — it is unknown until the
 * carrier is booked.
 *
 * Idempotent: both updates skip rows already moved off the default, so a second run finds
 * nothing. Raw `pg` on purpose, matching the other scripts: a data migration must not depend on
 * the ORM it may outlive.
 */

/** What the jsonb says, per source, so a count and a box array that disagree are visible. */
const SURVEY_SQL = `
  SELECT
    COUNT(*)::int                                                           AS with_packages,
    COUNT(*) FILTER (WHERE packages ? 'count')::int                         AS with_count,
    COUNT(*) FILTER (WHERE jsonb_typeof(packages->'boxes') = 'array'
                       AND jsonb_array_length(packages->'boxes') > 0)::int  AS with_boxes,
    COUNT(*) FILTER (WHERE packages ? 'totalWeightKg'
                       AND packages->>'totalWeightKg' IS NOT NULL)::int     AS with_weight,
    COUNT(*) FILTER (WHERE (packages->>'count') ~ '^[0-9]+$'
                       AND jsonb_typeof(packages->'boxes') = 'array'
                       AND jsonb_array_length(packages->'boxes') > 0
                       AND (packages->>'count')::int
                           <> jsonb_array_length(packages->'boxes'))::int   AS disagreeing
  FROM shipments
  WHERE packages IS NOT NULL
`;

/** The per-box dimensions migration B discards — counted before they go. */
const DIMENSIONS_SQL = `
  SELECT COUNT(*)::int AS shipments, SUM(jsonb_array_length(packages->'boxes'))::int AS boxes
  FROM shipments
  WHERE jsonb_typeof(packages->'boxes') = 'array'
    AND jsonb_array_length(packages->'boxes') > 0
`;

/*
 * The count first, the box array second. A row with neither keeps the column default of 1 rather
 * than being written to 1 explicitly, so "nobody said" and "somebody said one" stay separable in
 * `updated_at` if this ever has to be unpicked.
 *
 * `box_count = 1` in the WHERE is what makes it idempotent AND safe to re-run after a vendor has
 * corrected a count by hand: a row already moved off the default is a statement, not a gap.
 */
const APPLY_BOX_COUNT_SQL = `
  UPDATE shipments
  SET box_count = GREATEST(1, COALESCE(
        NULLIF(regexp_replace(COALESCE(packages->>'count', ''), '[^0-9]', '', 'g'), '')::int,
        CASE WHEN jsonb_typeof(packages->'boxes') = 'array'
             THEN NULLIF(jsonb_array_length(packages->'boxes'), 0) END
      )),
      updated_at = now()
  WHERE packages IS NOT NULL
    AND box_count = 1
    AND COALESCE(
          NULLIF(regexp_replace(COALESCE(packages->>'count', ''), '[^0-9]', '', 'g'), '')::int,
          CASE WHEN jsonb_typeof(packages->'boxes') = 'array'
               THEN NULLIF(jsonb_array_length(packages->'boxes'), 0) END
        ) > 1
`;

const APPLY_WEIGHT_SQL = `
  UPDATE shipments
  SET total_weight_kg = (packages->>'totalWeightKg')::numeric,
      updated_at = now()
  WHERE total_weight_kg IS NULL
    AND packages->>'totalWeightKg' ~ '^[0-9]+(\\.[0-9]+)?$'
`;

async function main(): Promise<void> {
  const isApply = process.argv.includes('--apply');
  const pool = new pg.Pool({ connectionString: env.databaseUrl, ssl: env.ssl });
  const client = await pool.connect();

  try {
    const { rows: survey } = await client.query(SURVEY_SQL);
    logger.info(survey[0], 'packing lists, by what they actually say');
    if ((survey[0]?.disagreeing ?? 0) > 0) {
      // The whole reason the jsonb is being replaced: `count` and `boxes.length` are the same
      // fact twice and nothing made them agree. Where they differ, `count` is what is taken.
      logger.warn(
        { disagreeing: survey[0].disagreeing },
        'packing lists whose count contradicts their box array — count wins',
      );
    }

    const { rows: dimensions } = await client.query(DIMENSIONS_SQL);
    if ((dimensions[0]?.boxes ?? 0) > 0) {
      logger.warn(
        dimensions[0],
        'per-box dimensions will be dropped with `packages` — nothing collects or reads them',
      );
    }

    if (!isApply) {
      logger.info('dry run — re-run with --apply to write');
      return;
    }

    await client.query('BEGIN');
    const counts = await client.query(APPLY_BOX_COUNT_SQL);
    const weights = await client.query(APPLY_WEIGHT_SQL);
    await client.query('COMMIT');

    logger.info(
      { boxCountsWritten: counts.rowCount ?? 0, weightsWritten: weights.rowCount ?? 0 },
      'shipment box counts and total weights written',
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
  logger.fatal({ err }, 'shipment box count backfill failed');
  process.exit(1);
});
