import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { env } from '../config/env.js';

/**
 * CLI: replace the LOCAL dev database with a copy of the shared one, then migrate.
 *   npm run db:refresh-local              (dry run — prints the plan, touches nothing)
 *   npm run db:refresh-local -- --apply   (do it)
 *
 * WHY THIS EXISTS
 *
 * A local database is only useful for testing migrations if its applied history matches the
 * branch point. Ours drifted: 0196-0199 were regenerated with fresh timestamps to clear a
 * high-water mark on the shared database, so the same SQL carried two different `when`s. Drizzle
 * decides what to apply by TIMESTAMP, not by content hash, so it queued four migrations that had
 * already run and died on the first — `column "shipped_mpn" does not exist`.
 *
 * Stamping them by hand fixed that afternoon. This fixes the cause: a dump carries
 * `drizzle.__drizzle_migrations` with it, so the local history becomes the shared one's, and a
 * branch's own migrations then apply on top of exactly what they were written against.
 *
 * SAFETY
 *
 * The source is only ever READ (`pg_dump`). The target is DROPPED, so the script refuses to run
 * unless it resolves to a loopback host — there is no flag to override that, because the cost of
 * being wrong is someone else's data.
 *
 * Both halves run INSIDE the postgres container: it can reach the shared host directly, it is
 * the only place `pg_dump` exists on this machine, and keeping the dump there means 63MB of real
 * customer data never lands on the host filesystem.
 */

/**
 * Hosts that may be dropped. Not configurable: see SAFETY above.
 *
 * NOT sufficient on its own, and the half that catches less. This script talks to two servers —
 * the dump, the drop and the restore go through `docker exec`, while the guard, the row count
 * and the migration go through `DATABASE_URL` — and a loopback hostname says nothing about
 * whether they are the same one. `assertSameServer` is the half that does.
 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Where the dump lives inside the container, for the seconds between dump and restore. */
const DUMP_PATH = '/tmp/xor-refresh.dump';

const CONTAINER = process.env.XOR_PG_CONTAINER ?? 'xor-dev-postgres';

const APPLY = process.argv.includes('--apply');
const SKIP_MIGRATE = process.argv.includes('--skip-migrate');

/** `docker exec` with the output captured. Throws with stderr attached on a non-zero exit. */
const inContainer = (args: string[], passwordEnv?: string): string => {
  const envArgs = passwordEnv ? ['-e', `PGPASSWORD=${passwordEnv}`] : [];
  return execFileSync('docker', ['exec', ...envArgs, CONTAINER, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
};

/** One value out of a database, via psql's unaligned tuples-only mode. */
const psqlValue = (database: string, sql: string): string =>
  inContainer(['psql', '-U', 'postgres', '-d', database, '-tAc', sql]).trim();

/**
 * The shared database to copy FROM, read from the `PG*` vars.
 *
 * Deliberately not `env.databaseUrl`: that is the TARGET, and it points at the container
 * whenever `.env.local` is in place. The two must be read from different places or a mistake in
 * one would silently make this a no-op that looks like it worked.
 */
const source = {
  host: process.env.PGHOST,
  port: process.env.PGPORT ?? '5432',
  database: process.env.PGDATABASE,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
};

const target = new URL(env.databaseUrl);

/**
 * Refuse unless the server this script is about to DROP from is the same one it will verify and
 * migrate afterwards.
 *
 * The loopback check above compares a hostname; this compares the cluster itself. A Postgres
 * reports a `system_identifier` generated at initdb, so two servers cannot share one however
 * their addresses are spelled. Read once through `DATABASE_URL` and once through `docker exec`,
 * they must match.
 *
 * Why a hostname is not enough: a machine can easily have two Postgres on loopback — a native
 * install on 5432 and this container on 5433 is the ordinary case. `DATABASE_URL` naming the
 * wrong one passes the loopback check, after which the drop and restore hit the CONTAINER while
 * the verification and the migration hit the OTHER server, which nothing touched. The run then
 * reports success having refreshed a database nobody uses and dropped one somebody does. A
 * loopback SSH tunnel to the shared host is the same hole with worse consequences.
 */
const assertSameServer = async (): Promise<void> => {
  const viaContainer = psqlValue(
    'postgres',
    'select system_identifier from pg_control_system()',
  );

  // `postgres` rather than the target database: the one being refreshed may not exist yet, and
  // the identifier belongs to the cluster either way.
  const probe = new pg.Client({
    host: target.hostname,
    port: Number(target.port || 5432),
    user: decodeURIComponent(target.username),
    password: decodeURIComponent(target.password),
    database: 'postgres',
  });
  await probe.connect();
  const { rows } = await probe.query<{ id: string }>(
    'select system_identifier::text as id from pg_control_system()',
  );
  await probe.end();
  const viaUrl = rows[0]?.id ?? '';

  if (!viaUrl || viaUrl !== viaContainer) {
    throw new Error(
      `Refusing to drop: DATABASE_URL and container "${CONTAINER}" are different Postgres ` +
        `servers (${target.hostname}:${target.port || 5432} reports ${viaUrl || 'nothing'}, ` +
        `the container reports ${viaContainer}). Dropping would hit the container while the ` +
        'verification and migration hit the other one. Point DATABASE_URL at the container, or ' +
        'set XOR_PG_CONTAINER to the container that serves it.',
    );
  }
};

const main = async (): Promise<void> => {
  if (!source.host || !source.database || !source.user || !source.password) {
    throw new Error(
      'The source database is not configured. PGHOST, PGDATABASE, PGUSER and PGPASSWORD must all be set in .env.',
    );
  }

  const targetDb = target.pathname.slice(1);

  console.log(
    '  from :',
    `${source.user}@${source.host}:${source.port}/${source.database}`,
  );
  console.log(
    '  to   :',
    `${target.username}@${target.hostname}:${target.port}/${targetDb}`,
  );
  console.log('  via  :', `container ${CONTAINER}`);

  /*
   * The one check that matters. `DROP DATABASE` against the shared host would be unrecoverable,
   * so this refuses anything but a loopback target and says what it saw.
   */
  if (!LOCAL_HOSTS.has(target.hostname)) {
    throw new Error(
      `Refusing to drop a non-local database. DATABASE_URL points at "${target.hostname}", ` +
        'and this script only ever drops a loopback host. Check that .env.local is in place.',
    );
  }
  if (target.hostname === source.host) {
    throw new Error('Source and target are the same host. Refusing to drop the source.');
  }

  if (!APPLY) {
    console.log('\nDRY RUN — nothing has been touched. What --apply would do:');
    console.log(
      '  0. check the container and DATABASE_URL are the SAME Postgres, and stop if not',
    );
    console.log(`  1. pg_dump the source into ${DUMP_PATH} inside the container`);
    console.log(
      `  2. disconnect every session on "${targetDb}", then DROP and CREATE it`,
    );
    console.log('  3. pg_restore the dump into it');
    console.log(
      `  4. ${SKIP_MIGRATE ? 'stop (--skip-migrate)' : "apply this branch's migrations"}`,
    );
    console.log('\nRe-run with --apply to go ahead.');
    return;
  }

  /*
   * Last gate before anything is destroyed, and the one the hostname check cannot stand in for.
   * Under --apply only: it opens a connection, which a dry run has no business doing.
   */
  await assertSameServer();
  console.log('\ncontainer and DATABASE_URL are the same server');

  // ── 1. dump ────────────────────────────────────────────────────────────────────────────────
  // Custom format: it restores in parallel and does not care that the dump was taken by a
  // slightly newer pg_dump than the server it came from.
  console.log('\ndumping the source…');
  inContainer(
    [
      'pg_dump',
      '-h',
      source.host,
      '-p',
      source.port,
      '-U',
      source.user,
      '-d',
      source.database,
      '--format=custom',
      '--no-owner',
      '--no-privileges',
      '--file',
      DUMP_PATH,
    ],
    source.password,
  );
  const dumpSize = inContainer(['sh', '-c', `du -h ${DUMP_PATH} | cut -f1`]).trim();
  console.log(`  dumped (${dumpSize})`);

  // ── 2. recreate the target ─────────────────────────────────────────────────────────────────
  /*
   * Connections have to go first: `DROP DATABASE` fails outright while anything holds a session,
   * and a dev machine usually has one — a running API, a `db:studio` tab, a psql prompt.
   */
  console.log(`recreating "${targetDb}"…`);
  psqlValue(
    'postgres',
    `select pg_terminate_backend(pid) from pg_stat_activity
       where datname = '${targetDb}' and pid <> pg_backend_pid()`,
  );
  psqlValue('postgres', `drop database if exists "${targetDb}"`);
  psqlValue('postgres', `create database "${targetDb}"`);

  // ── 3. restore ─────────────────────────────────────────────────────────────────────────────
  /*
   * `|| true`, and it is not laziness: pg_restore exits non-zero over harmless noise — a
   * comment on an extension it cannot own, a role grant that means nothing here. The restore is
   * verified below by counting what actually arrived, which is the check that matters.
   */
  console.log('restoring…');
  inContainer([
    'sh',
    '-c',
    `pg_restore -U postgres -d ${targetDb} --no-owner --no-privileges --jobs=4 ${DUMP_PATH} 2>/tmp/restore.log || true`,
  ]);
  const warnings = inContainer([
    'sh',
    '-c',
    'grep -c "^pg_restore: error" /tmp/restore.log || true',
  ]).trim();
  if (warnings !== '0' && warnings !== '') {
    console.log(
      `  pg_restore reported ${warnings} error line(s); showing the first few:`,
    );
    console.log(inContainer(['sh', '-c', 'head -5 /tmp/restore.log || true']));
  }
  inContainer(['sh', '-c', `rm -f ${DUMP_PATH}`]);

  // ── 4. verify what landed ──────────────────────────────────────────────────────────────────
  const client = new pg.Client({ connectionString: env.databaseUrl });
  await client.connect();
  const [{ tables }] = (
    await client.query<{ tables: number }>(
      `select count(*)::int tables from information_schema.tables where table_schema = 'public'`,
    )
  ).rows;
  const [{ rows: liveRows }] = (
    await client.query<{ rows: number }>(
      'select coalesce(sum(n_live_tup), 0)::int rows from pg_stat_user_tables',
    )
  ).rows;
  const [mark] = (
    await client.query<{ applied: number; newest: string | null }>(
      `select count(*)::int applied, to_char(to_timestamp(max(created_at) / 1000) at time zone 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS"Z"') newest
         from drizzle.__drizzle_migrations`,
    )
  ).rows;
  await client.end();

  console.log(`  ${tables} tables, ~${liveRows.toLocaleString('en-IN')} rows`);
  console.log(
    `  migration history: ${mark?.applied ?? 0} applied, newest ${mark?.newest ?? '-'}`,
  );

  if (liveRows === 0) {
    throw new Error(
      'The restore produced an empty database. Check /tmp/restore.log in the container.',
    );
  }

  // ── 5. this branch's own migrations, on top of what main had ───────────────────────────────
  if (SKIP_MIGRATE) {
    console.log(
      '\nSkipping migrations (--skip-migrate). Run `npm run db:migrate` when ready.',
    );
    return;
  }
  console.log('\napplying this branch’s migrations…');
  /*
   * `node tsx migrate.ts`, not `npm run db:migrate`.
   *
   * Going through npm needs a shell on Windows, where npm is a `.cmd`, and both ways out are
   * bad: `shell: true` concatenates arguments unescaped (Node's DEP0190), while naming
   * `npm.cmd` without a shell throws EINVAL, because Node refuses to spawn batch files directly
   * since CVE-2024-27980. The first attempt here took the second route and the migration step
   * silently stopped running.
   *
   * Spawning the interpreter we are already running under sidesteps all of it, and `migrate.ts`
   * cannot simply be imported: it invokes its own `main()` on load without exporting or
   * awaiting it, so an import would resolve before the migration finished.
   */
  execFileSync(
    process.execPath,
    ['node_modules/tsx/dist/cli.mjs', 'src/scripts/migrate.ts'],
    { stdio: 'inherit' },
  );
  console.log('\nLocal database now matches the shared one, plus this branch.');
};

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
