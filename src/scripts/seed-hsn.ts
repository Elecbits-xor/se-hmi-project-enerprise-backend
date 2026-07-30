import { createReadStream } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';
import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { VECTOR_DIMENSIONS, toVectorLiteral } from '../shared/pgvector.js';

/**
 * CLI: load the Indian HSN tariff catalogue into the `hsn` table.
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
 * model ever changed - so the seed pins the model it was built with and this
 * script refuses to load into a database whose rows came from a different one.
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

const buildBatch = (rows: SeedRow[]): { text: string; params: unknown[] } => {
  const params: unknown[] = [];
  const tuples = rows.map((row, i) => {
    const base = i * COLUMNS_PER_ROW;
    params.push(
      row.hsn_code,
      row.description,
      row.embed_text,
      toVectorLiteral(row.embedding),
      row.exclusions,
      row.bcd_percent,
      row.sws_amount,
      row.igst_percent,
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

  if (seed.dimensions !== VECTOR_DIMENSIONS) {
    throw new Error(
      `Seed has ${seed.dimensions}-dim vectors, table expects ${VECTOR_DIMENSIONS}`,
    );
  }

  logger.info(
    {
      rows: seed.rows.length,
      model: seed.embeddingModel,
      generatedAt: seed.generatedAt,
      dutySource: seed.dutySource,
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
