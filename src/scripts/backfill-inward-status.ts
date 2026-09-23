import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

/**
 * CLI: recompute every receipt's status from its rows.
 *   npm run db:backfill-inward-status -- --apply     (omit --apply for a dry run)
 *
 * `inwards.status` is STORED, not derived on read, and `refreshReceivingStatus` only runs when a
 * GRN is created or issued. Two things therefore need correcting in place:
 *
 *  1. Receipts marked `completed` while a line is still short. Until the quantity rule landed, a
 *     line counted as finished the moment it had ANY carton, so one carton of 150 against a line
 *     expecting 300 completed the receipt. `completed` is what the detail screen disables its
 *     Add carton on, so those receipts cannot take the missing stock — and cannot refresh their
 *     own status either, because the refresh only fires on the GRN action they can no longer
 *     reach. That deadlock is the reason this script exists rather than leaving the rows to heal.
 *
 *  2. Receipts whose stored status simply drifted, because whatever last changed their rows was
 *     not a GRN create or issue.
 *
 * Idempotent: it writes the same CASE `refreshReceivingStatus` writes, so a second run is a no-op.
 * Only `in_progress`, `verified` and `completed` are touched — `expected` has not arrived and
 * `cancelled` is a deliberate end state, neither of which is derivable from the rows.
 *
 * Raw `pg` on purpose, matching the other scripts: a data migration must not depend on the ORM it
 * may outlive.
 */

/** The single source of the rule. Kept identical to `refreshReceivingStatus`. */
const DERIVED_STATUS = `(CASE
  WHEN EXISTS (
    SELECT 1 FROM inward_lines l
    WHERE l.inward_id = i.id
      AND COALESCE((
        SELECT SUM(gl.received_qty) FROM grn_lines gl
        JOIN grns g ON g.id = gl.grn_id
        WHERE gl.inward_line_id = l.id AND g.status <> 'cancelled'
      ), 0) < l.expected_qty
      AND NOT EXISTS (
        SELECT 1 FROM inward_discrepancies d
        WHERE d.inward_line_id = l.id AND d.status = 'resolved'
      )
  ) THEN 'verified'
  WHEN EXISTS (
    SELECT 1 FROM inward_discrepancies d
    WHERE d.inward_id = i.id AND d.status = 'open'
  ) THEN 'verified'
  ELSE 'completed'
END)`;

const PREVIEW_SQL = `
  SELECT i.inward_number, i.status::text AS stored, ${DERIVED_STATUS} AS derived
  FROM inwards i
  WHERE i.status IN ('in_progress', 'verified', 'completed')
    AND i.status::text <> ${DERIVED_STATUS}
  ORDER BY i.inward_number
`;

const APPLY_SQL = `
  UPDATE inwards i
  SET status = (${DERIVED_STATUS})::inward_status, updated_at = now()
  WHERE i.status IN ('in_progress', 'verified', 'completed')
    AND i.status::text <> ${DERIVED_STATUS}
`;

async function main(): Promise<void> {
  const isApply = process.argv.includes('--apply');
  const pool = new pg.Pool({ connectionString: env.databaseUrl, ssl: env.ssl });
  const client = await pool.connect();

  try {
    const { rows } = await client.query<{
      inward_number: string;
      stored: string;
      derived: string;
    }>(PREVIEW_SQL);

    for (const row of rows) {
      logger.info(
        { inward: row.inward_number, from: row.stored, to: row.derived },
        'receipt status out of step with its rows',
      );
    }

    if (!isApply) {
      logger.info({ wouldUpdate: rows.length }, 'dry run — re-run with --apply to write');
      return;
    }

    await client.query('BEGIN');
    const result = await client.query(APPLY_SQL);
    await client.query('COMMIT');

    logger.info({ updated: result.rowCount ?? 0 }, 'receipt statuses recomputed');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'Inward status backfill failed');
  process.exit(1);
});
