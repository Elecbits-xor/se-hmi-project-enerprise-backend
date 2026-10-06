import { db } from '../db/index.js';
import { logger } from '../config/logger.js';
import { createInwardRepository } from '../features/inward/inward.repository.js';

/**
 * CLI: repair receipts left stale by GRN cancellations made before cancel re-derived them.
 *   npm run db:repair-cancelled-grn-receipts -- --apply     (omit --apply for a dry run)
 *
 * Cancelling a GRN used to leave `inward_lines.received_qty` still counting the cancelled
 * cartons, so the line read as fully received and the screen hid its Create GRN. It also left
 * the GRN's IQC tasks in the inspection queue. This:
 *
 *   1. re-derives `received_qty` for every line whose stored figure disagrees with its live GRNs,
 *   2. re-derives each affected receipt's status, through the same repository call the app uses,
 *   3. removes IQC tasks of cancelled GRNs that nobody started, and REPORTS any that were started
 *      — those carry a quality record and are for a person to resolve, not a script.
 *
 * Idempotent: a repaired line agrees with its GRNs, so a second run finds nothing.
 *
 * Through `DbClient` rather than raw `pg`, unlike the other data scripts, so the receipt status is
 * computed by the one implementation of that rule instead of a copy that could drift from it.
 */

const STALE_LINES_SQL = `
  SELECT l.id, l.inward_id, l.org_id, l.received_qty AS stored, d.derived
    FROM inward_lines l
    CROSS JOIN LATERAL (
      -- NULL ("not yet received") when no live carton remains, except on a line with no expected
      -- quantity, which must keep a number; the same rule the GRN repository applies.
      SELECT COALESCE(SUM(gl.received_qty)::int, CASE WHEN l.expected_qty IS NULL THEN 0 END) AS derived
        FROM grn_lines gl
        JOIN grns g ON g.id = gl.grn_id
       WHERE gl.inward_line_id = l.id AND g.status <> 'cancelled'
    ) d
   WHERE l.received_qty IS DISTINCT FROM d.derived
     AND EXISTS (SELECT 1 FROM grn_lines gl WHERE gl.inward_line_id = l.id)`;

const FIX_LINE_SQL = `UPDATE inward_lines SET received_qty = $2, updated_at = now() WHERE id = $1`;

const ORPHAN_TASKS_SQL = `
  SELECT t.id, t.org_id, t.task_number, t.status, g.id AS grn_id, g.grn_number
    FROM iqc_tasks t
    JOIN grn_lines gl ON gl.id = t.grn_line_id
    JOIN grns g ON g.id = gl.grn_id
   WHERE g.status = 'cancelled'`;

// `lots.iqc_task_id` restricts the delete; the cancelled receipt's lot simply has no inspection.
const DETACH_LOTS_SQL = `UPDATE lots SET iqc_task_id = NULL WHERE iqc_task_id = $1`;

const DELETE_TASK_SQL = `DELETE FROM iqc_tasks WHERE id = $1 AND status = 'awaiting_iqc'`;

const AUDIT_SQL = `
  INSERT INTO iqc_audit_logs (org_id, event_type, entity_type, entity_id, details, note)
  VALUES ($1, 'task_cancelled', 'task', $2, $3::jsonb, $4)`;

async function main(): Promise<void> {
  const isApply = process.argv.includes('--apply');

  const staleLines = await db.query<{
    id: string;
    inward_id: string;
    org_id: string;
    stored: number | null;
    derived: number | null;
  }>(STALE_LINES_SQL);
  const tasks = await db.query<{
    id: string;
    org_id: string;
    task_number: string;
    status: string;
    grn_id: string;
    grn_number: string;
  }>(ORPHAN_TASKS_SQL);

  for (const line of staleLines) {
    logger.info(
      {
        inwardId: line.inward_id,
        lineId: line.id,
        stored: line.stored,
        derived: line.derived,
      },
      isApply ? 'resetting received qty' : 'would reset received qty',
    );
  }
  const removable = tasks.filter((task) => task.status === 'awaiting_iqc');
  for (const task of tasks) {
    if (task.status !== 'awaiting_iqc') {
      logger.warn(
        { taskNumber: task.task_number, status: task.status, grnNumber: task.grn_number },
        'iqc task of a cancelled grn was already started; resolve it by hand',
      );
      continue;
    }
    logger.info(
      { taskNumber: task.task_number, grnNumber: task.grn_number },
      isApply ? 'removing unstarted iqc task' : 'would remove unstarted iqc task',
    );
  }

  if (!isApply) {
    logger.info(
      { staleLines: staleLines.length, tasksToRemove: removable.length },
      'dry run — re-run with --apply',
    );
    return;
  }

  const inwardKeys = await db.transaction(async (tx) => {
    for (const line of staleLines) {
      await tx.query(FIX_LINE_SQL, [line.id, line.derived]);
    }
    for (const task of removable) {
      await tx.query(DETACH_LOTS_SQL, [task.id]);
      await tx.query(DELETE_TASK_SQL, [task.id]);
      await tx.query(AUDIT_SQL, [
        task.org_id,
        task.task_number,
        JSON.stringify({ grnId: task.grn_id, grnNumber: task.grn_number, repair: true }),
        `Removed ${task.task_number}: ${task.grn_number} was cancelled`,
      ]);
    }
    const inwards = new Map(staleLines.map((line) => [line.inward_id, line.org_id]));
    const repo = createInwardRepository(tx);
    for (const [inwardId, orgId] of inwards) {
      await repo.refreshReceivingStatus(orgId, inwardId);
    }
    return inwards.size;
  });

  logger.info(
    {
      linesReset: staleLines.length,
      inwardsRefreshed: inwardKeys,
      tasksRemoved: removable.length,
    },
    'cancelled grn repair applied',
  );
}

main()
  .catch((err: unknown) => {
    logger.fatal({ err }, 'Cancelled GRN repair failed');
    process.exitCode = 1;
  })
  .finally(() => db.close());
