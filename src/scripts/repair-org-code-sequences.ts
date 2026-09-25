/**
 * Bring `org_code_sequences` back in line with the committed schema.
 *
 * THE DRIFT: the database's primary key is `(org_id, kind, series)` and carries a `series` column
 * that NO committed migration creates — it arrived from a branch that was applied and never
 * merged, which is the failure CLAUDE.md §4 warns about ("applying from a branch that is later
 * dropped"). `src/db/schema/sequences.ts` declares `primaryKey({ columns: [orgId, kind] })`, and
 * drizzle's snapshot agrees, so `db:generate` emits nothing — the divergence is invisible to it.
 *
 * THE SYMPTOM: `allocateOrgCode` upserts with `ON CONFLICT (org_id, kind)`, which cannot match a
 * three-column key. Every code allocation fails — plants, warehouses, bins, containers — so
 * creating a warehouse or a bin is impossible for anyone on main.
 *
 * WHY A SCRIPT AND NOT A MIGRATION: a migration describes a change to the committed schema. This
 * is a repair of a database that wandered away from it, and the schema it is being restored to is
 * already what the journal and the snapshot describe. A migration here would be a no-op in a
 * fresh database and would leave the snapshot claiming a change that never happened.
 *
 * SAFE: every row's `series` is the default empty string, so dropping it loses nothing. The
 * script refuses if that is ever untrue. Dry by default — pass `--apply` to write.
 */
import { createDbClient } from '../db/client.js';
import { logger } from '../config/logger.js';

const apply = process.argv.includes('--apply');

const run = async (): Promise<void> => {
  const db = createDbClient();
  try {
    const [pk] = await db.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'org_code_sequences'::regclass AND contype = 'p'`,
    );
    if (!pk) {
      logger.error(
        'org_code_sequences has no primary key at all — not something to guess at',
      );
      return;
    }
    if (!pk.def.includes('series')) {
      logger.info({ pk: pk.def }, 'already correct, nothing to repair');
      return;
    }

    // Refuse rather than destroy: a non-empty series would mean somebody is genuinely using it,
    // and this script has no way to know what the right answer is then.
    const populated = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM org_code_sequences WHERE series <> ''`,
    );
    if (Number(populated[0]?.n ?? 0) > 0) {
      logger.error(
        { rows: populated[0]?.n },
        'series holds real values — resolve by hand rather than dropping it',
      );
      return;
    }

    logger.info({ pk: pk.def, apply }, 'org_code_sequences repair');
    if (!apply) {
      logger.info(
        'would DROP COLUMN series (taking the 3-column PK with it) and re-add PK (org_id, kind)',
      );
      logger.info('dry run — pass --apply to write');
      return;
    }

    await db.transaction(async (tx) => {
      // Dropping the column drops the primary key that includes it, so the two steps are one
      // statement apart and must not be separated by a failure.
      await tx.query('ALTER TABLE org_code_sequences DROP COLUMN series');
      await tx.query(
        'ALTER TABLE org_code_sequences ADD CONSTRAINT org_code_sequences_org_id_kind_pk PRIMARY KEY (org_id, kind)',
      );
    });

    const [after] = await db.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'org_code_sequences'::regclass AND contype = 'p'`,
    );
    logger.info({ pk: after?.def }, 'repaired');
  } finally {
    await db.close();
  }
};

await run();
