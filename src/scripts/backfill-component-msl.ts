import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { mslCodeFromSupplier } from '../features/msl/msl.code.js';

/**
 * CLI: classify the components we already hold enough data to classify.
 *   npm run db:backfill-component-msl
 *
 * DigiKey has been sending the moisture sensitivity level all along — it sits in
 * `supplier_offers.raw->'Classifications'->>'MoistureSensitivityLevel'` on every cached offer —
 * and the mapper dropped it, because only the fields we read were typed. The mapper now keeps it,
 * so new enrichments carry it; this fills in what was already fetched.
 *
 * **No API call.** The data is on disk, so this costs one read and one update rather than 179
 * DigiKey requests against a rate limit.
 *
 * Idempotent and conservative:
 *   - fills only where `msl_level_id IS NULL` — it never overwrites a classification;
 *   - resolves through the SAME normaliser the enrichment path uses, so a backfilled part and a
 *     freshly enriched one cannot disagree;
 *   - a wording it cannot place is counted and named, never guessed at.
 *
 * Mouser sends no moisture field at all, so a part sourced only from Mouser stays unclassified
 * until somebody at the gate reads it off the label. That is reported, not hidden.
 */

const CANDIDATES_SQL = `
  SELECT c.id,
         c.mpn,
         s.raw->'Classifications'->>'MoistureSensitivityLevel' AS raw_msl
  FROM components c
  JOIN supplier_offers s ON s.component_id = c.id AND s.source = 'digikey'
  WHERE c.msl_level_id IS NULL
    AND s.raw->'Classifications'->>'MoistureSensitivityLevel' IS NOT NULL
`;

const UPDATE_SQL = `
  UPDATE components c
  SET msl_raw = v.raw_msl,
      msl_level_id = l.id,
      updated_at = now()
  FROM unnest($1::uuid[], $2::text[], $3::text[]) AS v(id, raw_msl, code)
  JOIN global_msl_levels l ON l.code = v.code
  WHERE c.id = v.id AND c.msl_level_id IS NULL
`;

type Candidate = { id: string; mpn: string; raw_msl: string };

async function main(): Promise<void> {
  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const candidates = (await client.query<Candidate>(CANDIDATES_SQL)).rows;

    // Resolve every wording first, so an unrecognised one is reported as a group rather than
    // discovered halfway through a write.
    const resolved: { id: string; raw: string; code: string }[] = [];
    const unmapped: { mpn: string; raw: string }[] = [];
    for (const row of candidates) {
      const code = mslCodeFromSupplier(row.raw_msl);
      if (code) resolved.push({ id: row.id, raw: row.raw_msl, code });
      else unmapped.push({ mpn: row.mpn, raw: row.raw_msl });
    }

    const updated =
      resolved.length === 0
        ? 0
        : ((
            await client.query(UPDATE_SQL, [
              resolved.map((r) => r.id),
              resolved.map((r) => r.raw),
              resolved.map((r) => r.code),
            ])
          ).rowCount ?? 0);

    const [{ remaining }] = (
      await client.query<{ remaining: number }>(
        `SELECT count(*)::int AS remaining FROM components WHERE msl_level_id IS NULL`,
      )
    ).rows;

    await client.query('COMMIT');

    if (unmapped.length > 0) {
      // Named, not counted: a wording nobody recognised is either a new DigiKey phrasing or a
      // level the seed is missing, and both need a person to look.
      logger.warn({ unmapped }, 'moisture wordings left unresolved');
    }

    logger.info(
      {
        candidates: candidates.length,
        updated,
        unmapped: unmapped.length,
        // These are the parts nothing can classify: Mouser carries no moisture field.
        stillUnclassified: remaining,
      },
      'component MSL backfilled',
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
  logger.fatal({ err }, 'component MSL backfill failed');
  process.exit(1);
});
