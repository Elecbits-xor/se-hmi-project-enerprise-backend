import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

/**
 * CLI: compare the migration journal against what the database has actually applied.
 *   npm run db:status
 *
 * Read-only. Run it before `db:generate` and after `db:migrate`. It exists because neither
 * command reports the two ways this repository's migrations have gone wrong:
 *
 *   1. **A ghost ahead of the journal.** Drizzle applies a migration only when its journal
 *      `when` is NEWER than the newest applied row, so a row recorded for a migration that was
 *      later dropped from the branch sits there as a high-water mark and silently hides every
 *      migration created before it — while `db:migrate` still reports success.
 *   2. **A migration committed without its `meta/<n>_snapshot.json`.** `db:generate` then diffs
 *      against an older picture of the schema and re-emits tables that already exist. The
 *      output looks like a migration and would fail on the first CREATE TABLE.
 *
 * **What this deliberately does NOT do is tell you, per migration, whether it is applied.**
 * Neither key survives here: journal `when` values have been edited by hand after the fact, and
 * the stored hash is of the file's bytes AS APPLIED — which no longer matches a file checked
 * out with different line endings, or one edited afterwards. Claiming "0089 is not applied"
 * when `fx_rates` plainly exists would be worse than saying nothing. So per-file agreement is
 * reported as a count, not a verdict, and the checks that DO fail the command are the two
 * above, both of which are decided by evidence that has not been mutated.
 *
 * Raw `pg`, like `migrate.ts` and for the same reason: this must keep working when the ORM or
 * the schema modules do not.
 */

const MIGRATIONS_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../migrations',
);

type JournalEntry = { idx: number; when: number; tag: string };

const readJournal = (): JournalEntry[] => {
  const path = resolve(MIGRATIONS_DIR, 'meta/_journal.json');
  const journal = JSON.parse(readFileSync(path, 'utf8')) as { entries: JournalEntry[] };
  return [...journal.entries].sort((a, b) => a.when - b.when);
};

/** The hash drizzle stores: sha256 of the migration file's contents when it ran. */
const hashOf = (tag: string): string | null => {
  const path = resolve(MIGRATIONS_DIR, `${tag}.sql`);
  if (!existsSync(path)) return null;
  return createHash('sha256').update(readFileSync(path, 'utf8')).digest('hex');
};

async function main() {
  const entries = readJournal();
  const newest = entries.at(-1);
  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 1,
    connectionTimeoutMillis: 10_000,
  });

  try {
    const { rows } = await pool.query<{ hash: string; created_at: string }>(
      'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at',
    );
    const highWater = rows.length ? Number(rows[rows.length - 1].created_at) : 0;

    // Rows stamped LATER than anything in the journal. Whatever they were, the journal does not
    // have them — and they are what decides whether older migrations can still be applied.
    const ahead = rows.filter((r) => Number(r.created_at) > (newest?.when ?? 0));

    const appliedHashes = new Set(rows.map((r) => r.hash));
    const recognised = entries.filter((e) => {
      const hash = hashOf(e.tag);
      return hash !== null && appliedHashes.has(hash);
    }).length;

    const missingSnapshots = entries.filter(
      (e) =>
        !existsSync(
          resolve(MIGRATIONS_DIR, `meta/${String(e.idx).padStart(4, '0')}_snapshot.json`),
        ),
    );

    logger.info(
      {
        journalEntries: entries.length,
        appliedRows: rows.length,
        newestJournalEntry: newest
          ? `${newest.tag} (${new Date(newest.when).toISOString()})`
          : null,
        highWaterMark: highWater ? new Date(highWater).toISOString() : null,
        filesMatchingAnAppliedHash: `${recognised}/${entries.length}`,
      },
      'migration state',
    );

    if (missingSnapshots.length) {
      logger.warn(
        { tags: missingSnapshots.map((e) => e.tag) },
        'committed without a meta snapshot — db:generate diffs against an older schema until a later generate overwrites it',
      );
    }

    if (ahead.length) {
      logger.error(
        {
          rows: ahead.map((r) => new Date(Number(r.created_at)).toISOString()),
          newestJournalEntry: newest?.tag,
        },
        'applied rows are stamped after the newest journal entry — any migration created before them will be skipped without a word',
      );
      process.exitCode = 1;
      return;
    }

    logger.info(
      'the journal leads the database: a newly generated migration will apply normally',
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  logger.fatal({ err }, 'Could not read the migration state');
  process.exit(1);
});
