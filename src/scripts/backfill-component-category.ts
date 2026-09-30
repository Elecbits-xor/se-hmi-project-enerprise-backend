import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { componentCategoryFromCatalogue } from '../features/inventory/component-category.js';

/**
 * CLI: give every existing component its family (`specs.category`).
 *   npm run db:backfill-component-category
 *
 * Components created before the family existed have none, and the IPN format that prints it
 * needs one on every part. New components get it on create; this fills in the rest.
 *
 * The family is read off the catalogue the same way the create path reads it — through the
 * linked catalogue row, else the catalogue row with the same MPN (`normalizeMpn` is trim +
 * lowercase, which is what `mpn_key` holds) — and through the SAME mapper, so a backfilled part
 * and a freshly created one cannot disagree. A part no rule places gets `Oth`, and the ones that
 * had catalogue text but still landed there are named so the rules can be extended.
 *
 * Idempotent: only components with no `category` are touched, so a family someone has already
 * picked is never overwritten.
 */

const CANDIDATES_SQL = `
  SELECT m.id,
         m.material_code,
         coalesce(linked.category, by_mpn.category) AS catalogue_category
  FROM materials m
  LEFT JOIN components linked ON linked.id = m.component_id
  LEFT JOIN components by_mpn ON by_mpn.mpn_key = lower(trim(m.specs->>'mpn'))
  WHERE m.item_type = 'component'
    AND m.specs->>'category' IS NULL
`;

const UPDATE_SQL = `
  UPDATE materials m
  SET specs = m.specs || jsonb_build_object('category', v.category),
      updated_at = now()
  FROM unnest($1::uuid[], $2::text[]) AS v(id, category)
  WHERE m.id = v.id AND m.specs->>'category' IS NULL
`;

type Candidate = { id: string; material_code: string; catalogue_category: string | null };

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

    const resolved = candidates.map((row) => ({
      id: row.id,
      category: componentCategoryFromCatalogue(row.catalogue_category) ?? 'Oth',
    }));
    // Catalogue text that no rule placed: either a new distributor wording or a missing rule.
    const unplaced = candidates
      .filter(
        (row) =>
          row.catalogue_category &&
          !componentCategoryFromCatalogue(row.catalogue_category),
      )
      .map((row) => ({
        materialCode: row.material_code,
        category: row.catalogue_category,
      }));

    const updated =
      resolved.length === 0
        ? 0
        : ((
            await client.query(UPDATE_SQL, [
              resolved.map((r) => r.id),
              resolved.map((r) => r.category),
            ])
          ).rowCount ?? 0);

    await client.query('COMMIT');

    if (unplaced.length > 0) {
      logger.warn({ unplaced }, 'catalogue categories no rule places; filed as Oth');
    }

    const byCategory: Record<string, number> = {};
    for (const r of resolved) byCategory[r.category] = (byCategory[r.category] ?? 0) + 1;
    logger.info(
      { candidates: candidates.length, updated, byCategory },
      'component category backfilled',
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
  logger.fatal({ err }, 'component category backfill failed');
  process.exit(1);
});
