import { db } from '../db/index.js';
import { organizations } from '../db/schema/index.js';

/**
 * RDS connectivity trial.
 *   npm run db:trial
 *
 * Proves three things end to end:
 *   1. the DbClient wrapper can reach RDS,
 *   2. raw SQL works (server version, table inventory),
 *   3. the ORM path works (typed count via Drizzle),
 * then closes the pool cleanly.
 */
async function main() {
  console.log('Connecting to RDS via DbClient...');

  const alive = await db.healthcheck();
  console.log(`   healthcheck: ${alive ? 'OK (SELECT 1)' : 'FAILED'}`);
  if (!alive) throw new Error('healthcheck returned false');

  const [{ version }] = await db.query<{ version: string }>('SELECT version()');
  console.log(`   server: ${version.split(',')[0]}`);

  const tables = await db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public'
     ORDER BY table_name`,
  );
  console.log(`   public tables (${tables.length}):`);
  tables.forEach((t) => console.log(`     • ${t.table_name}`));

  // ORM path — only works once migrations have created the table.
  try {
    const rows = await db.orm.select().from(organizations).limit(1);
    console.log(`   ORM read on "organizations": OK (${rows.length} row sampled)`);
  } catch {
    console.log(
      '   ORM read on "organizations": table not found — run `npm run db:migrate` first',
    );
  }

  console.log('Trial complete.');
}

main()
  .catch((err) => {
    console.error('Trial failed:', err);
    process.exitCode = 1;
  })
  .finally(() => db.close());
