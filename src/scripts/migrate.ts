import pg from 'pg';
import { env } from '../config/env.js';
import { runMigrations } from '../db/migrator.js';

/**
 * CLI: apply pending SQL migrations against the configured database.
 *   npm run db:migrate
 *
 * Uses a plain `pg` pool on purpose — migrations are infrastructure and must
 * not depend on the ORM behind the DbClient wrapper.
 */
async function main() {
  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  try {
    const { applied, skipped } = await runMigrations(pool);
    if (applied.length) {
      console.log(`Applied ${applied.length} migration(s):`);
      applied.forEach((m) => console.log(`   + ${m}`));
    } else {
      console.log('Database already up to date.');
    }
    if (skipped.length) {
      console.log(`   (${skipped.length} already applied)`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
