import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

/**
 * CLI: give a project's BOM lines back the catalogue part that sourcing resolved for them.
 *   npm run db:backfill-origin-line-components            (writes)
 *   npm run db:backfill-origin-line-components -- --dry-run (counts only)
 *
 * A project that is copied for pricing never has its own lines enriched: they wait as
 * `awaiting_quote` while the copy is sourced, and the mirror writes the outcome back. That write
 * set `component_id` to the origin line's OWN value — always empty at that point — so every
 * mirrored line read "sourced" with no part. The mirror now carries the copy's part across; this
 * fills in the lines it already settled.
 *
 * Two passes, in order, and each fills only lines that are still empty — nothing is overwritten:
 *   1. from the copy line (`origin_line_id` points back at the origin) — the part the worker
 *      actually resolved;
 *   2. from the line's own quote offers, which froze the part they priced — for a line whose
 *      copy has since gone, or that was priced some other way.
 *
 * Idempotent: a second run finds nothing to fill.
 */

const FROM_COPY_SQL = `
  UPDATE bom_line_items o
  SET component_id = c.component_id,
      updated_at = now()
  FROM (
    SELECT DISTINCT ON (origin_line_id) origin_line_id, component_id
    FROM bom_line_items
    WHERE origin_line_id IS NOT NULL AND component_id IS NOT NULL
    ORDER BY origin_line_id, updated_at DESC
  ) c
  WHERE o.id = c.origin_line_id AND o.component_id IS NULL
`;

const FROM_OFFERS_SQL = `
  UPDATE bom_line_items o
  SET component_id = q.component_id,
      updated_at = now()
  FROM (
    SELECT DISTINCT ON (ql.bom_line_item_id) ql.bom_line_item_id, qo.component_id
    FROM bom_quote_lines ql
    JOIN bom_quote_offers qo ON qo.quote_line_id = ql.id
    WHERE qo.component_id IS NOT NULL
    ORDER BY ql.bom_line_item_id, qo.created_at DESC
  ) q
  WHERE o.id = q.bom_line_item_id AND o.component_id IS NULL
`;

const COUNT_SQL = {
  fromCopy: `
    SELECT count(*)::int AS n
    FROM bom_line_items o
    WHERE o.component_id IS NULL
      AND EXISTS (
        SELECT 1 FROM bom_line_items c
        WHERE c.origin_line_id = o.id AND c.component_id IS NOT NULL
      )`,
  missing: `
    SELECT count(*)::int AS n
    FROM bom_line_items
    WHERE component_id IS NULL AND enrichment_status = 'sourced'`,
};

async function main(): Promise<void> {
  const isDryRun = process.argv.includes('--dry-run');
  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  const client = await pool.connect();
  try {
    const count = async (sql: string): Promise<number> =>
      (await client.query<{ n: number }>(sql)).rows[0].n;

    const before = {
      sourcedWithoutPart: await count(COUNT_SQL.missing),
      fillableFromCopy: await count(COUNT_SQL.fromCopy),
    };

    if (isDryRun) {
      logger.info(before, 'origin line components: dry run, nothing written');
      return;
    }

    // All of it or none: a half-filled project reads as two different kinds of line.
    await client.query('BEGIN');
    const fromCopy = (await client.query(FROM_COPY_SQL)).rowCount ?? 0;
    const fromOffers = (await client.query(FROM_OFFERS_SQL)).rowCount ?? 0;
    await client.query('COMMIT');

    logger.info(
      {
        ...before,
        filledFromCopy: fromCopy,
        filledFromOffers: fromOffers,
        // Sourced lines still without a part: nothing anywhere names one.
        sourcedWithoutPartAfter: await count(COUNT_SQL.missing),
      },
      'origin line components backfilled',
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
  logger.fatal({ err }, 'origin line component backfill failed');
  process.exit(1);
});
