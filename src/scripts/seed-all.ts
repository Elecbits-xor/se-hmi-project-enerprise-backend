import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { env } from '../config/env.js';

/**
 * CLI: bring an EMPTY database to a usable state, in the one order that works.
 *   npm run db:seed-all              # print the plan, touch nothing
 *   npm run db:seed-all -- --apply   # actually run it
 *
 * There is no record anywhere else of which `db:*` scripts a new database needs or what has to
 * come first. That knowledge lived in whoever set up the last environment. This file is that
 * knowledge, executable: the ORDER below is the deliverable, the runner around it is incidental.
 *
 * -- The shape of the order --------------------------------------------------
 *
 *   1. MIGRATIONS      nothing below has a table to write to until these have run
 *   2. GLOBAL DATA     everything that belongs to no org - units, packagings, MSL levels, the
 *                      material and distributor category trees, duty rates, the permission and
 *                      notification catalogues. An org seed writes rows that point at these
 *   3. ELECBITS        the platform's own org, and the only one that must exist before the rest
 *   4. THE OTHER ORGS  GHP, JLCPCB, DigiKey, Mouser - order among them does not matter
 *   5. STATUS          a read, so the run ends by saying what the database now holds
 *
 *   SEEDS      load platform master data that the application cannot work without — units,
 *              packagings, categories, the platform's own orgs. Every
 *              one is idempotent by design, so this is safe to re-run.
 *   BACKFILLS  repair rows that already exist. On an empty database they are no-ops by
 *              definition — there is nothing to backfill. They are listed at the bottom of this
 *              file so nobody has to wonder whether they were forgotten.
 *   ONE-OFFS   `export-legacy-stock`, `renumber-material-codes`, `trial` — operator tools, never
 *              part of a setup.
 *
 * The only other hard dependency is stated by the script itself: `seed-distributor-categories`
 * refuses to run unless `seed-material-categories` has loaded the shared categories its mapping
 * points at. Within the global block the order is otherwise free, and is kept stable because a
 * stable order is cheaper to read than a justified one.
 *
 * Only one hard dependency exists, and the script states it itself:
 *   - `seed-distributor-categories` refuses to run unless `seed-material-categories` has loaded
 *     the shared categories its mapping points at.
 *
 * **The permission catalogue is the step a fresh environment most easily runs without.** It loads
 * `data/permission-seed.json` into the five catalogue tables. Skipped, **every non-owner is
 * refused on every gated route** - and because owners bypass the permission check, the
 * environment looks healthy until the second person logs in. The file is not committed, so a
 * checkout without it skips the step and says so in the plan rather than failing.
 *
 * ── Re-running ───────────────────────────────────────────────────────────────
 *
 * Every step is idempotent, so a second full run is safe and is the normal way to pick up a seed
 * list that changed. After a failure, `--from <id>` resumes rather than starting over.
 *
 * Dry by default: a seed run that
 * migrates a database because somebody pressed up-arrow in the wrong terminal is not a tool worth
 * having. Nothing runs without `--apply`.
 *
 * `console` rather than the logger on purpose, and the one place this repo allows it (CLAUDE.md
 * §6): the output here is a human reading an ordered checklist, not an event stream to query.
 */

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

type Step = {
  /** Stable handle for `--from` / `--only`. */
  id: string;
  /**
   * The script that does the work, by PATH — never a reimplementation of it.
   *
   * A path rather than an `npm run` alias because package.json now carries only the handful of
   * commands a person types. Every seed is reached through this file, and `--only <id>` is how
   * you run one of them by hand.
   */
  script: string;
  args?: string[];
  what: string;
  /** Why it sits here and not elsewhere. Printed in the plan. */
  why: string;
  /**
   * A file this step needs. Missing means the artifact was never committed (the HSN corpus is
   * ~100 MB and is built, not stored), which is a skip, not a failure.
   */
  needsFile?: string;
  /** Environment pairs the step fails fast on. Missing means skip, with a reason. */
  needsEnv?: string[];
};

/* -------------------------------------------------------------------------- */
/*  The order                                                                  */
/* -------------------------------------------------------------------------- */

const STEPS: Step[] = [
  {
    id: 'migrate',
    script: 'src/scripts/migrate.ts',
    what: 'apply every pending migration',
    why: 'nothing below has a table to write to until this has run',
  },

  // --- Global masters. No dependencies between the first three; they are simply needed before
  //     anything that points at them.
  {
    id: 'units',
    script: 'src/scripts/seed/seed-units.ts',
    what: 'unit-of-measure catalogue (global_uoms)',
    why: 'an org seed, a BOM line and a receipt all resolve a base unit; "Pieces" must exist',
  },
  {
    id: 'packagings',
    script: 'src/scripts/seed/seed-packagings.ts',
    what: 'packaging catalogue (reel, tray, tube, bag, box, strip)',
    why: 'the twin of the unit list — a quantity carries a unit, a shipment carries a packaging',
  },
  {
    id: 'msl-levels',
    script: 'src/scripts/seed/seed-msl-levels.ts',
    what: 'moisture sensitivity levels (J-STD-020)',
    why: 'a transcription of the standard; nothing references it yet, but goods-in will',
  },
  {
    id: 'material-categories',
    script: 'src/scripts/seed/seed-material-categories.ts',
    args: ['--apply'],
    what: 'the shared default material categories',
    why: 'MUST precede distributor-categories, whose mapping points at these codes',
  },
  {
    id: 'distributor-categories',
    script: 'src/scripts/seed/seed-distributor-categories.ts',
    args: ['--apply'],
    what: 'the DigiKey/Mouser category tree and its mapping to our codes',
    why: 'refuses to run if a shared material category is missing — hence the step above',
  },

  // --- Tariff data. Still global: a duty rate belongs to a tariff line, not to an org.
  {
    id: 'hsn-rates',
    script: 'src/scripts/seed/seed-hsn-rates.ts',
    needsFile: 'data/hsn-tariff-rates.json',
    what: 'CBIC duty rates into hsn_import_rules',
    why: 'component sourcing prices an import from these; they load without the corpus',
  },

  // --- Permissions. System rows only (org_id NULL), so global like everything above.
  {
    id: 'permissions',
    script: 'src/scripts/seed-permissions.ts',
    needsFile: 'data/permission-seed.json',
    what: 'the system permission catalogue, groups and dependencies',
    why: 'every gated route resolves against these rows; without them only owners get in',
  },

  // --- Notifications. One row per event type, owned by no org, so global like the above.
  {
    id: 'notification-events',
    script: 'src/scripts/seed-notification-events.ts',
    needsFile: 'data/notification-events.json',
    what: 'the notification catalogue into notification_event_types',
    why:
      'the readable mirror of the code catalogue; notifications send without it, but the ' +
      'table stays empty or stale. Regenerate the file with `-- --export` when events change',
  },
  {
    id: 'notification-recipient-policies',
    script: 'src/scripts/seed-notification-recipient-policies.ts',
    needsFile: 'data/notification-recipient-policies.json',
    what: 'the fixed addresses events email on top of their members',
    why:
      'without it the new-project alerts reach nobody; strategies stay on the code defaults ' +
      'and the platform keeps whatever it changed through the API',
  },
  // --- ELECBITS, before every other org. Each of them links to elecbits in both directions and
  //     only WARNS when it is missing, so the wrong order here produces orgs with no
  //     relationships and a run that still exits 0.
  //
  //     Also the first step that touches Cognito: everything from here down can fail for a
  //     reason Postgres cannot explain, which is why it is all at the end.
  {
    id: 'elecbits',
    script: 'src/scripts/seed/seed-elecbits.ts',
    needsEnv: ['ELECBITS_ADMIN_EMAIL', 'ELECBITS_ADMIN_PASSWORD'],
    what: 'the default vendor org + its Cognito admin + a verified vendor profile',
    why:
      'every new customer org auto-connects to elecbits at signup, and it authors API fab ' +
      'quotes — signup is broken until this org exists',
  },
  // --- The other platform orgs. Each links ITSELF to elecbits above; none depends on another,
  //     so the order here carries no meaning.
  {
    id: 'ghp',
    script: 'src/scripts/seed/seed-ghp.ts',
    needsEnv: ['GHP_ADMIN_EMAIL', 'GHP_ADMIN_PASSWORD'],
    what: "GHP, elecbits' assembly factory",
    why: 'assembly work is forwarded here',
  },
  {
    id: 'jlcpcb',
    script: 'src/scripts/seed/seed-jlcpcb.ts',
    needsEnv: ['JLCPCB_ADMIN_EMAIL', 'JLCPCB_ADMIN_PASSWORD'],
    what: 'JLCPCB, customer + verified vendor face',
    why: 'the fabrication quoting counterparty',
  },
  {
    id: 'mouser',
    script: 'src/scripts/seed/seed-mouser.ts',
    needsEnv: ['MOUSER_ADMIN_EMAIL', 'MOUSER_ADMIN_PASSWORD'],
    what: 'Mouser, customer + verified vendor face',
    why: 'distributor offers are forwarded under this org',
  },
  {
    id: 'digikey',
    script: 'src/scripts/seed/seed-digikey.ts',
    needsEnv: ['DIGIKEY_ADMIN_EMAIL', 'DIGIKEY_ADMIN_PASSWORD'],
    what: 'DigiKey, customer + verified vendor face',
    why: 'the other distributor the enrichment worker quotes through',
  },
  {
    id: 'status',
    script: 'src/scripts/db-status.ts',
    what: 'report applied migrations against the journal',
    why: 'the only check that catches a migration applied without its snapshot — read it',
  },
];

/**
 * Scripts that exist but are NOT part of a setup. Listed so the absence is a decision on record
 * rather than something the next person assumes was an oversight.
 *
 * This list used to hold thirteen backfills, repairs and operator tools. They have been deleted
 * from the repository: each repaired rows that existed at one moment, and that moment has passed.
 */
const NOT_FOR_A_FRESH_DATABASE: ReadonlyArray<readonly [string, string]> = [
  ['npm run db:trial', 'a connectivity check, not a setup step'],
  ['npm run db:refresh-local', 'replaces a LOCAL database with a copy of the shared one'],
];

/* -------------------------------------------------------------------------- */
/*  Preflight                                                                  */
/* -------------------------------------------------------------------------- */

type Preflight = { ok: boolean; hasVector: boolean };

/**
 * Prove the database is reachable and can do what the migrations will ask of it, BEFORE anything
 * is written. The pgvector check is the one that earns its place: migration `0019` runs
 * `CREATE EXTENSION vector` and takes the whole run down with it on an engine that lacks the
 * extension — a failure that is cheap here and expensive halfway through a deploy.
 */
const preflight = async (): Promise<Preflight> => {
  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 1,
    connectionTimeoutMillis: 10_000,
  });

  try {
    const { rows } = await pool.query<{ db: string; usr: string; version: string }>(
      `select current_database() as db, current_user as usr, version() as version`,
    );
    const row = rows[0];
    console.log(`  database   ${row.db} as ${row.usr}`);
    console.log(`  server     ${row.version.split(',')[0]}`);

    const vector = await pool.query<{ installed: string | null }>(
      `select installed_version as installed from pg_available_extensions where name = 'vector'`,
    );
    const hasVector = vector.rows.length > 0;
    console.log(
      hasVector
        ? `  pgvector   available${vector.rows[0].installed ? ' (installed)' : ''}`
        : '  pgvector   NOT AVAILABLE — migration 0019 will fail on CREATE EXTENSION vector',
    );

    return { ok: true, hasVector };
  } catch (err) {
    console.error(`  cannot reach the database: ${(err as Error).message}`);
    return { ok: false, hasVector: false };
  } finally {
    await pool.end();
  }
};

/* -------------------------------------------------------------------------- */
/*  Runner                                                                     */
/* -------------------------------------------------------------------------- */

/** Why a step will not run, or null when it will. */
const skipReason = (step: Step): string | null => {
  if (step.needsFile && !existsSync(resolve(APP_ROOT, step.needsFile))) {
    return `${step.needsFile} is not in this checkout`;
  }
  const missing = (step.needsEnv ?? []).filter((key) => !process.env[key]);
  return missing.length ? `${missing.join(' and ')} not set` : null;
};

/**
 * Each step runs as its own process rather than being imported.
 *
 * Not a style choice: every script in this directory ends in `main().catch(() => process.exit(1))`
 * at the top level, so importing one would run it during module resolution and then kill the
 * run on its way out. A child process also means a step that crashes cannot leave a half-open
 * pool behind in this one.
 *
 * `npx tsx <path>` rather than `npm run <alias>`: package.json no longer carries an entry per
 * seed, and one indirection fewer is one fewer thing that can point at a file that has moved.
 *
 * `shell: true` because `npx` is `npx.cmd` on Windows and this is run from a Windows laptop as
 * often as from CI.
 */
const runStep = (step: Step): boolean => {
  const args = step.args?.length ? ` ${step.args.join(' ')}` : '';
  const result = spawnSync(`npx tsx ${step.script}${args}`, {
    cwd: APP_ROOT,
    stdio: 'inherit',
    shell: true,
  });
  return result.status === 0;
};

const main = async (): Promise<void> => {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const valueOf = (flag: string): string | undefined => {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const from = valueOf('--from');
  const only = valueOf('--only');

  for (const flag of [from, only]) {
    if (flag && !STEPS.some((step) => step.id === flag)) {
      console.error(
        `unknown step "${flag}". Known: ${STEPS.map((s) => s.id).join(', ')}`,
      );
      process.exit(2);
    }
  }

  const fromIndex = from ? STEPS.findIndex((step) => step.id === from) : 0;
  const planned = only
    ? STEPS.filter((step) => step.id === only)
    : STEPS.slice(fromIndex);

  console.log('\nSeed all\n');
  const checks = await preflight();
  if (!checks.ok) process.exit(1);

  /*
   * Refuse rather than discover it halfway. `CREATE EXTENSION vector` is inside migration 0019,
   * so a run against an engine without pgvector dies with eighteen migrations applied and the
   * rest pending — a state that is far more work to reason about than a refusal here.
   */
  const needsVector = planned.some(
    (step) => step.id === 'migrate' || step.id === 'hsn-corpus',
  );
  if (!checks.hasVector && needsVector) {
    console.error(
      '\npgvector is not available on this server, and the plan includes a step that needs it.',
    );
    console.error(
      'Enable it on the parameter group, or run with --from elecbits to skip.\n',
    );
    if (apply) process.exit(1);
  }

  console.log(`\n${planned.length} step(s), in order:\n`);
  for (const [index, step] of planned.entries()) {
    const skip = skipReason(step);
    const number = String(index + 1).padStart(2, ' ');
    console.log(
      `${number}. ${step.id.padEnd(24)} ${skip ? 'SKIP' : 'run '}  ${step.what}`,
    );
    console.log(`    ${step.why}`);
    if (skip) console.log(`    skipped: ${skip}`);
  }

  if (!apply) {
    console.log('\nDry run. Nothing was touched — pass --apply to execute.\n');
    console.log('Scripts that exist but are not part of a setup:');
    for (const [script, reason] of NOT_FOR_A_FRESH_DATABASE) {
      console.log(`  ${script.padEnd(38)} ${reason}`);
    }
    console.log('');
    return;
  }

  const skipped: string[] = [];
  for (const [index, step] of planned.entries()) {
    const skip = skipReason(step);
    if (skip) {
      skipped.push(`${step.id} (${skip})`);
      continue;
    }

    console.log(
      `\n--- [${index + 1}/${planned.length}] ${step.id} -------------------------`,
    );
    if (!runStep(step)) {
      console.error(`\nFAILED at "${step.id}". Nothing after it ran.`);
      console.error(
        `Fix the cause, then resume:  npm run db:seed-all -- --apply --from ${step.id}`,
      );
      process.exit(1);
    }
  }

  console.log('\nBootstrap complete.');
  if (skipped.length) {
    console.log('\nSkipped:');
    for (const line of skipped) console.log(`  ${line}`);
  }
  console.log('');
};

main().catch((err: unknown) => {
  console.error('Bootstrap failed:', err);
  process.exit(1);
});
