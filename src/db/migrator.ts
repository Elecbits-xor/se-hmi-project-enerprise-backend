import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';

/**
 * Tiny, ORM-agnostic migration runner.
 *
 * It applies every `*.sql` file in /migrations in filename order, inside a
 * transaction, and records what it has applied in `schema_migrations`. Because
 * it talks to a plain `pg` Pool — not Drizzle — migrations stay independent of
 * whichever ORM the app uses behind the DbClient wrapper.
 */

const MIGRATIONS_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../migrations',
);

async function ensureMigrationsTable(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name        text PRIMARY KEY,
      applied_at  timestamptz NOT NULL DEFAULT now()
    );
  `);
}

async function appliedMigrations(pool: Pool): Promise<Set<string>> {
  const { rows } = await pool.query<{ name: string }>(
    'SELECT name FROM schema_migrations',
  );
  return new Set(rows.map((r) => r.name));
}

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

// Arbitrary but fixed key so every instance contends for the same lock.
const MIGRATION_LOCK_KEY = 4_812_007;

export async function runMigrations(pool: Pool): Promise<MigrationResult> {
  // Serialize migrations across instances: when several app tasks boot at once,
  // only the lock holder applies; the rest block here, then find everything
  // already applied. Session-level advisory lock on a dedicated connection.
  const lock = await pool.connect();
  try {
    await lock.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    return await applyPending(pool);
  } finally {
    await lock.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    lock.release();
  }
}

async function applyPending(pool: Pool): Promise<MigrationResult> {
  await ensureMigrationsTable(pool);
  const already = await appliedMigrations(pool);

  const files = (await readdir(MIGRATIONS_DIR))
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const result: MigrationResult = { applied: [], skipped: [] };

  for (const file of files) {
    if (already.has(file)) {
      result.skipped.push(file);
      continue;
    }

    const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      result.applied.push(file);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`, {
        cause: err,
      });
    } finally {
      client.release();
    }
  }

  return result;
}
