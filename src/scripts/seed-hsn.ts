import { createReadStream } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';
import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
// The corpus width is declared by the feature that owns the corpus, so the seed
// and the queries run against it can never disagree about what was stored.
import { EMBEDDING_DIMENSIONS } from '../features/mpn/mpn.hsn.service.js';
import { toVectorLiteral } from '../shared/helpers/helpers.js';

/**
 * CLI: load the Indian HSN tariff catalogue into the `hsn_import_rules` table.
 *   npm run db:seed-hsn
 *
 * The seed is a build artifact produced from the classifier corpus, not
 * something generated here: it carries the composed tariff descriptions, the
 * enriched search text, precomputed 1024-dim Titan embeddings, exclusion terms
 * and CBIC duty rates.
 *
 * The vectors ship with the file rather than being generated at seed time on
 * purpose. Re-embedding would cost ~1,900 Bedrock calls per environment and,
 * worse, would silently produce a different vector space if the configured
 * model ever changed. The artifact names the model it was built with, and that
 * is logged on every load - but only the WIDTH is enforced below, because the
 * table stores no model id to compare against. Two different models at 1024-d
 * would load without complaint.
 *
 * Idempotent: re-running upserts every row, so this is safe to run on deploy.
 * Raw `pg` on purpose, matching migrate.ts - a data load must not depend on the
 * ORM it may outlive, and the vector literal has no Drizzle representation.
 */

// dist/scripts/seed-hsn.js -> ../../data/hsn-seed.json.gz === <app root>/data/...
const SEED_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../data/hsn-seed.json.gz',
);

/** Rows per INSERT. Each row carries 1024 floats, so a larger batch risks
 *  exceeding the parameter limit and produces a multi-megabyte statement. */
const BATCH_SIZE = 100;

/**
 * One row of the seed artifact. The file also carries `bcd_schedule`,
 * `bcd_source` and `effective_percent`; the table stores neither the statutory
 * rate nor a precomputed total, so those are read past rather than loaded.
 */
type SeedRow = {
  hsn_code: string;
  description: string;
  embed_text: string;
  embedding: number[];
  exclusions: string[];
  bcd_percent: number | null;
  /** `sws_amount` in the artifact — percentage POINTS of value, not a rate. */
  sws_amount: number | null;
  igst_percent: number | null;
};

type SeedFile = {
  generatedAt: string;
  embeddingModel: string;
  dimensions: number;
  count: number;
  dutySource: string;
  rows: SeedRow[];
};

const readSeed = async (path: string): Promise<SeedFile> => {
  const chunks: Buffer[] = [];
  const stream = createReadStream(path).pipe(createGunzip());
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as SeedFile;
};

const UPSERT_SQL = `
  INSERT INTO hsn_import_rules (
    hsn_code, description, embed_text, embedding, exclusions,
    bcd_percent, sws_percent, igst_percent, updated_at
  )
  VALUES %VALUES%
  ON CONFLICT (hsn_code) DO UPDATE SET
    description  = EXCLUDED.description,
    embed_text   = EXCLUDED.embed_text,
    embedding    = EXCLUDED.embedding,
    exclusions   = EXCLUDED.exclusions,
    bcd_percent  = EXCLUDED.bcd_percent,
    sws_percent  = EXCLUDED.sws_percent,
    igst_percent = EXCLUDED.igst_percent,
    updated_at   = now()
`;

const COLUMNS_PER_ROW = 8;

/**
 * Fallback duty rates, applied when CBIC's 2025-26 schedule carries no figure for
 * a code (a handful are in the guidebook but absent from CBIC, most likely HS-2022
 * renumbering). 10% BCD and 18% IGST are the common electronics case, and SWS is
 * levied at 10% OF THE BCD AMOUNT — hence the multiplier rather than a constant.
 *
 * These match the service's DEFAULT_DUTY, so a part that lands on a rate-less code
 * and one that couldn't be classified at all quote the same figures.
 *
 * Note the trade-off: imputing here means the stored row can no longer distinguish
 * "CBIC says 10%" from "we assumed 10%". Storing NULL preserved that provenance.
 */
const DEFAULT_BCD_PERCENT = 10.0;
const DEFAULT_IGST_PERCENT = 18.0;
const SWS_RATE_ON_BCD = 0.1;

/** Duty for one row, with the fallbacks applied. SWS derives from the BCD that
 *  will actually be stored, so a defaulted BCD yields a consistent SWS. */
const resolveDuty = (row: SeedRow): { bcd: number; sws: number; igst: number } => {
  const bcd = row.bcd_percent ?? DEFAULT_BCD_PERCENT;
  return {
    bcd,
    sws: row.sws_amount ?? bcd * SWS_RATE_ON_BCD,
    igst: row.igst_percent ?? DEFAULT_IGST_PERCENT,
  };
};

const buildBatch = (rows: SeedRow[]): { text: string; params: unknown[] } => {
  const params: unknown[] = [];
  const tuples = rows.map((row, i) => {
    const base = i * COLUMNS_PER_ROW;
    const duty = resolveDuty(row);
    params.push(
      row.hsn_code,
      row.description,
      row.embed_text,
      toVectorLiteral(row.embedding),
      row.exclusions,
      duty.bcd,
      duty.sws,
      duty.igst,
    );
    // $4 is cast explicitly: the driver sends the vector literal as text and
    // Postgres will not infer the target type from a bare parameter.
    return (
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}::vector, $${base + 5}::text[], ` +
      `$${base + 6}, $${base + 7}, $${base + 8}, now())`
    );
  });
  return { text: UPSERT_SQL.replace('%VALUES%', tuples.join(',\n')), params };
};

async function main(): Promise<void> {
  const seed = await readSeed(SEED_FILE);

  if (seed.dimensions !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Seed has ${seed.dimensions}-dim vectors, table expects ${EMBEDDING_DIMENSIONS}`,
    );
  }

  // Every stored rate is non-null once the fallbacks are applied, so the count of
  // imputed rows is the only place that distinction survives — log it, or a
  // guessed rate becomes indistinguishable from a published one.
  const imputed = seed.rows.filter(
    (r) => r.bcd_percent === null || r.sws_amount === null || r.igst_percent === null,
  ).length;

  logger.info(
    {
      rows: seed.rows.length,
      model: seed.embeddingModel,
      generatedAt: seed.generatedAt,
      dutySource: seed.dutySource,
      imputedDuty: imputed,
    },
    'Loading HSN seed',
  );

  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  const client = await pool.connect();
  try {
    // A partial load is worse than none: the classifier would silently return
    // wrong nearest neighbours from an incomplete corpus.
    await client.query('BEGIN');

    let written = 0;
    for (let i = 0; i < seed.rows.length; i += BATCH_SIZE) {
      const { text, params } = buildBatch(seed.rows.slice(i, i + BATCH_SIZE));
      const result = await client.query(text, params);
      written += result.rowCount ?? 0;
    }

    await client.query('COMMIT');

    const [{ count }] = (
      await client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM hsn_import_rules',
      )
    ).rows;
    // BCD is the column a classification is useless without; 13 codes legitimately
    // have none (present in the guidebook, absent from CBIC 2025-26), so this is a
    // coverage figure to watch rather than an assertion.
    const [{ withDuty }] = (
      await client.query<{ withDuty: string }>(
        'SELECT count(*)::text AS "withDuty" FROM hsn_import_rules WHERE bcd_percent IS NOT NULL',
      )
    ).rows;

    logger.info(
      { written, total: Number(count), withDuty: Number(withDuty) },
      'HSN seed loaded',
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'HSN seed failed');
  process.exit(1);
});
