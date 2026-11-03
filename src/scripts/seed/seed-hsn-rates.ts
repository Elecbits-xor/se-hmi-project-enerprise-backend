import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

/**
 * CLI: load the Indian HSN tariff DUTY RATES into `hsn_import_rules`.
 *   npm run db:seed-hsn-rates
 *
 * Loads only what MCMA needs: given a code a component already carries, what duty does it
 * attract? The rate columns are the source of truth for component sourcing's uplift defaults.
 *
 * This was once one half of a pair. The other, `seed-hsn.ts`, loaded the classifier corpus —
 * composed descriptions, enriched search text, 1024-dim embeddings and exclusion terms — from a
 * build artifact that cost ~1,900 Bedrock calls to produce and was never committed. It has been
 * deleted; this half survives because duty rates are just numbers and load on their own, which
 * is what let an environment price imports correctly without ever having the corpus.
 *
 * A row seeded here therefore has no vector, which is the right shape rather than a gap: it is
 * reachable BY CODE, which is how duty is looked up, and invisible TO SEARCH, which is how
 * classification works. Whatever loads the corpus next fills the vectors in on these same rows.
 *
 * Idempotent: upserts on the code and NEVER touches `embed_text` / `embedding`, so re-running
 * after the corpus load does not wipe the vectors it put there.
 *
 * Raw `pg` on purpose, matching migrate.ts — a data load must not depend on the ORM it may
 * outlive.
 */

// dist/scripts/seed/seed-hsn-rates.js -> ../../../data/... === <app root>/data/...
const RATES_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../data/hsn-tariff-rates.json',
);

/** One tariff line's duty, as the rates file carries it. Percentages are strings so the decimal
 *  survives the round trip exactly — these are financial values, not measurements. */
type TariffRate = {
  hsnCode: string;
  description: string;
  /** Effective BCD on the assessable value. */
  bcdPercent: string;
  /** Social welfare surcharge, as percentage POINTS of assessable value — 0.75 against a 7.5%
   *  BCD. NOT a rate on the duty: 49 of these lines are not 10% of it, and 3 levy it on a zero
   *  BCD, which a rate-on-duty cannot express. */
  swsPercent: string;
  /** IGST on the import. */
  igstPercent: string;
};

const BATCH_SIZE = 200;

const main = async (): Promise<void> => {
  const raw = await readFile(RATES_FILE, 'utf8');
  const rates = JSON.parse(raw) as TariffRate[];

  if (!Array.isArray(rates) || rates.length === 0) {
    throw new Error(`no tariff rates found in ${RATES_FILE}`);
  }

  const client = new pg.Client({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
  });
  await client.connect();

  try {
    let written = 0;
    for (let i = 0; i < rates.length; i += BATCH_SIZE) {
      const batch = rates.slice(i, i + BATCH_SIZE);

      const values: unknown[] = [];
      const tuples = batch.map((r, n) => {
        const b = n * 5;
        values.push(r.hsnCode, r.description, r.bcdPercent, r.swsPercent, r.igstPercent);
        return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5})`;
      });

      // `embed_text` / `embedding` are absent from both the insert and the update on purpose:
      // this loader owns the rates and nothing else, so a later corpus load is not undone by
      // re-running it — and a corpus already loaded is not wiped by running it now.
      const result = await client.query(
        `INSERT INTO hsn_import_rules
           (hsn_code, description, bcd_percent, sws_percent, igst_percent)
         VALUES ${tuples.join(', ')}
         ON CONFLICT (hsn_code) DO UPDATE SET
           description  = EXCLUDED.description,
           bcd_percent  = EXCLUDED.bcd_percent,
           sws_percent  = EXCLUDED.sws_percent,
           igst_percent = EXCLUDED.igst_percent,
           updated_at   = now()`,
        values,
      );
      written += result.rowCount ?? 0;
    }

    const [{ total, withVectors }] = (
      await client.query(
        `SELECT count(*)::int AS total,
                count(embedding)::int AS "withVectors"
           FROM hsn_import_rules`,
      )
    ).rows as { total: number; withVectors: number }[];

    logger.info(
      { written, total, withVectors, file: RATES_FILE },
      'HSN tariff rates seeded',
    );
  } finally {
    await client.end();
  }
};

main().catch((err) => {
  logger.fatal({ err }, 'HSN rate seed failed');
  process.exit(1);
});
