import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { env } from '../config/env.js';

/**
 * CLI: bring an EMPTY database to a usable state, in the one order that works.
 *   npm run db:bootstrap              # print the plan, touch nothing
 *   npm run db:bootstrap -- --apply   # actually run it
 *
 * There are thirty-odd `db:*` scripts in package.json and no record anywhere of which of them a
 * new database needs or what has to come first. That knowledge lived in whoever set up the last
 * environment. This file is that knowledge, executable: the ORDER below is the deliverable, the
 * runner around it is incidental.
 *
 * ── What a fresh database actually needs ─────────────────────────────────────
 *
 * Three kinds of script live in `src/scripts/`, and only two of them belong here:
 *
 *   SEEDS      load platform master data that the application cannot work without — units,
 *              packagings, categories, the permission catalogue, the platform's own orgs. Every
 *              one is idempotent by design, so this is safe to re-run.
 *   BACKFILLS  repair rows that already exist. On an empty database they are no-ops by
 *              definition — there is nothing to backfill. They are listed at the bottom of this
 *              file so nobody has to wonder whether they were forgotten.
 *   ONE-OFFS   `export-legacy-stock`, `renumber-material-codes`, `trial` — operator tools, never
 *              part of a setup.
 *
 * ── Why this order ───────────────────────────────────────────────────────────
 *
 * Only two hard dependencies exist, and both are stated by the scripts themselves:
 *   - `seed-distributor-categories` refuses to run unless `seed-material-categories` has loaded
 *     the shared categories its mapping points at;
 *   - `backfill-permissions` needs the `standard-access` group that `seed-permissions` creates.
 *
 * Everything else is ordered for a reason that is cheaper to keep than to rediscover:
 *   - migrations first, because nothing below has a table to write to;
 *   - the three global masters (units, packagings, MSL levels) before anything that references
 *     them — an org seed creates rows that point at a base unit;
 *   - duty RATES before the HSN corpus, because the corpus seeder fills vectors into rows the
 *     rate loader already created, while the rate loader never touches a vector. Either order
 *     ends in the same place; this one never leaves a row without a duty rate;
 *   - the platform's orgs last, because they are the only steps that reach outside Postgres (they
 *     create Cognito users) and so the only ones that can fail for a reason the database cannot
 *     explain.
 *
 * ── Re-running ───────────────────────────────────────────────────────────────
 *
 * Every step is idempotent, so a second full run is safe and is the normal way to pick up a seed
 * list that changed. After a failure, `--from <id>` resumes rather than starting over.
 *
 * Dry by default, like `seed-material-categories` and `backfill-system-bins`: a bootstrap that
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
  /** The npm script that does the work — never a reimplementation of it. */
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
    script: 'db:migrate',
    what: 'apply every pending migration',
    why: 'nothing below has a table to write to until this has run',
  },

  // --- Global masters. No dependencies between the first three; they are simply needed before
  //     anything that points at them.
  {
    id: 'units',
    script: 'db:seed-units',
    what: 'unit-of-measure catalogue (global_uoms)',
    why: 'an org seed, a BOM line and a receipt all resolve a base unit; "Pieces" must exist',
  },
  {
    id: 'packagings',
    script: 'db:seed-packagings',
    what: 'packaging catalogue (reel, tray, tube, bag, box, strip)',
    why: 'the twin of the unit list — a quantity carries a unit, a shipment carries a packaging',
  },
  {
    id: 'msl-levels',
    script: 'db:seed-msl-levels',
    what: 'moisture sensitivity levels (J-STD-020)',
    why: 'a transcription of the standard; nothing references it yet, but goods-in will',
  },
  {
    id: 'material-categories',
    script: 'db:seed-material-categories',
    args: ['--apply'],
    what: 'the shared default material categories',
    why: 'MUST precede distributor-categories, whose mapping points at these codes',
  },
  {
    id: 'distributor-categories',
    script: 'db:seed-distributor-categories',
    args: ['--apply'],
    what: 'the DigiKey/Mouser category tree and its mapping to our codes',
    why: 'refuses to run if a shared material category is missing — hence the step above',
  },

  // --- Tariff data. Rates are numbers and always loadable; the corpus is a build artifact.
  {
    id: 'hsn-rates',
    script: 'db:seed-hsn-rates',
    needsFile: 'data/hsn-tariff-rates.json',
    what: 'CBIC duty rates into hsn_import_rules',
    why: 'component sourcing prices an import from these; they load without the corpus',
  },
  {
    id: 'hsn-corpus',
    script: 'db:seed-hsn',
    needsFile: 'data/hsn-seed.json.gz',
    what: 'the HSN classifier corpus — descriptions, search text, 1024-dim embeddings',
    why: 'fills vectors into the rows the rate loader created; needs pgvector and the artifact',
  },

  // --- Permissions. The catalogue is source; the backfill is its companion.
  {
    id: 'permissions',
    script: 'db:seed-permissions',
    what: 'the system permission catalogue, groups and dependencies',
    why: 'every authorised route resolves against these rows; the app is unusable without them',
  },
  {
    id: 'permissions-backfill',
    script: 'db:backfill-permissions',
    what: 'give pre-existing non-owner memberships the standard-access group',
    why:
      'needs the group the step above creates. A NO-OP on a fresh database — kept so the same ' +
      'command also brings an existing one forward',
  },

  // --- Platform orgs. The only steps that touch Cognito, so the only ones that fail for a
  //     reason Postgres cannot explain. Last, deliberately.
  {
    id: 'elecbits',
    script: 'db:seed-elecbits',
    needsEnv: ['ELECBITS_ADMIN_EMAIL', 'ELECBITS_ADMIN_PASSWORD'],
    what: 'the default vendor org + its Cognito admin + a verified vendor profile',
    why:
      'every new customer org auto-connects to elecbits at signup, and it authors API fab ' +
      'quotes — signup is broken until this org exists',
  },
  {
    id: 'jlcpcb',
    script: 'db:seed-jlcpcb',
    needsEnv: ['JLCPCB_ADMIN_EMAIL', 'JLCPCB_ADMIN_PASSWORD'],
    what: 'JLCPCB, customer + verified vendor face',
    why: 'the fabrication quoting counterparty',
  },
  {
    id: 'mouser',
    script: 'db:seed-mouser',
    needsEnv: ['MOUSER_ADMIN_EMAIL', 'MOUSER_ADMIN_PASSWORD'],
    what: 'Mouser, customer + verified vendor face',
    why: 'distributor offers are forwarded under this org',
  },
  {
    id: 'digikey',
    script: 'db:seed-digikey',
    needsEnv: ['DIGIKEY_ADMIN_EMAIL', 'DIGIKEY_ADMIN_PASSWORD'],
    what: 'DigiKey, customer + verified vendor face',
    why: 'the other distributor the enrichment worker quotes through',
  },
  {
    id: 'ghp',
    script: 'db:seed-ghp',
    needsEnv: ['GHP_ADMIN_EMAIL', 'GHP_ADMIN_PASSWORD'],
    what: "GHP, elecbits' assembly factory",
    why: 'assembly work is forwarded here',
  },

  {
    id: 'status',
    script: 'db:status',
    what: 'report applied migrations against the journal',
    why: 'the only check that catches a migration applied without its snapshot — read it',
  },
];

/**
 * Deliberately NOT part of a fresh setup. Each one repairs rows that already exist, so on an
 * empty database it has nothing to do. Listed here so the absence is a decision on record rather
 * than something the next person assumes was an oversight.
 */
const NOT_FOR_A_FRESH_DATABASE: ReadonlyArray<readonly [string, string]> = [
  ['db:backfill-component-msl', 'fills MSL onto components already catalogued'],
  [
    'db:backfill-component-category',
    'files already-catalogued components under a category',
  ],
  [
    'db:backfill-origin-line-components',
    'links quote lines written before the column existed',
  ],
  ['db:backfill-inward-status', 'restates status on existing inward rows'],
  ['db:backfill-system-bins', 'gives warehouses created before system bins theirs'],
  ['db:backfill-material-catalogue', 'links material rows to catalogue parts'],
  ['db:publish-iqc-checklists', 'brings orgs seeded before a checklist change forward'],
  ['db:repair-default-aql-plan', 'repair, for a known bad state'],
  ['db:repair-cancelled-grn-receipts', 'repair, for a known bad state'],
  ['db:repair-org-code-sequences', 'repair, for a known bad state'],
  ['db:renumber-material-codes', 'operator tool — rewrites issued part numbers'],
  ['db:export-legacy-stock', 'an export, not a setup step'],
  ['db:trial', 'scratch script'],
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
 * bootstrap on its way out. A child process also means a step that crashes cannot leave a half-open
 * pool behind in this one.
 *
 * `shell: true` because `npm` is `npm.cmd` on Windows and this is run from a Windows laptop as
 * often as from CI.
 */
const runStep = (step: Step): boolean => {
  const args = step.args?.length ? ` -- ${step.args.join(' ')}` : '';
  const result = spawnSync(`npm run ${step.script}${args}`, {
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

  console.log('\nDatabase bootstrap\n');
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
      'Enable it on the parameter group, or run with --from permissions to skip.\n',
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
    console.log('Not part of a fresh setup (each repairs rows that already exist):');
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
        `Fix the cause, then resume:  npm run db:bootstrap -- --apply --from ${step.id}`,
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
