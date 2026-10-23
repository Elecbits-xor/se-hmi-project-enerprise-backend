import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

/**
 * CLI: clear the board name that vendor dispatches copied into a pcb receipt line's MPN.
 *   npx tsx src/scripts/backfill-pcb-line-mpn.ts -- --apply     (omit --apply for a dry run)
 *
 * A board has no MPN; a pcb line's identity is its description. Dispatch used to copy the board
 * name into `mpn` as well, which made the line contradict the pcb rule, so every edit of its part
 * details (CPN, MSL, RoHS) was refused. Dispatch no longer does that; this corrects the lines it
 * already wrote.
 *
 * The name is kept: it moves into `description` when that is empty, so no line loses the only
 * identity it has. Idempotent — a second run finds nothing to change.
 *
 * Raw `pg` on purpose, matching the other scripts: a data migration must not depend on the ORM it
 * may outlive.
 */

const PREVIEW_SQL = `
  SELECT i.inward_number, l.line_no, l.mpn, l.description
  FROM inward_lines l
  JOIN inwards i ON i.id = l.inward_id
  WHERE l.material_kind = 'pcb' AND l.mpn IS NOT NULL
  ORDER BY i.inward_number, l.line_no
`;

const APPLY_SQL = `
  UPDATE inward_lines
  SET description = COALESCE(NULLIF(TRIM(description), ''), mpn),
      mpn = NULL,
      updated_at = now()
  WHERE material_kind = 'pcb' AND mpn IS NOT NULL
`;

async function main(): Promise<void> {
  const isApply = process.argv.includes('--apply');
  const pool = new pg.Pool({ connectionString: env.databaseUrl, ssl: env.ssl });
  const client = await pool.connect();

  try {
    const { rows } = await client.query<{
      inward_number: string;
      line_no: number;
      mpn: string;
      description: string | null;
    }>(PREVIEW_SQL);

    for (const row of rows) {
      logger.info(
        {
          inward: row.inward_number,
          line: row.line_no,
          mpn: row.mpn,
          description: row.description,
        },
        'pcb line carries a board name as its MPN',
      );
    }

    if (!isApply) {
      logger.info({ wouldUpdate: rows.length }, 'dry run — re-run with --apply to write');
      return;
    }

    await client.query('BEGIN');
    const result = await client.query(APPLY_SQL);
    await client.query('COMMIT');

    logger.info({ updated: result.rowCount ?? 0 }, 'pcb line MPNs cleared');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'pcb line MPN backfill failed');
  process.exit(1);
});
