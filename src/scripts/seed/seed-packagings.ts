import pg from 'pg';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import {
  packagingCodeOf,
  packagingSymbolOf,
} from '../../features/packaging/packaging.code.js';

/**
 * CLI: load the platform's packaging list into `packagings`.
 *   npm run db:seed-packagings
 *
 * The twin of `db:seed-units`, and for the same reason: a catalogue belongs in a script that can
 * be corrected and re-run, not in a migration that is frozen the day it is written.
 *
 * A packaging is NOT a unit. A unit is a fixed amount; a box is a container whose contents vary,
 * so a quantity is counted in a unit and the packaging travels beside it — `10000 pcs on 2 reels`,
 * never `2 reel`. The two lists are separate tables for that reason.
 *
 * Idempotent, with the same two rules as `seed-units.ts`:
 *   - a row in the list is inserted, or its name, symbol and description are brought back in line
 *     with it. Its STATUS is left alone — retiring a form is a decision staff made, not this
 *     file's to reverse;
 *   - a row that has LEFT the list is deleted, but only if the SEED created it
 *     (`created_by_membership_id IS NULL`). A form staff added on the platform is theirs.
 *
 * **Rows now DO reference a packaging** — a catalogue request that created one, and a container's
 * type — so the guard below refuses to delete one anything names, exactly as the unit seed does.
 * Components and shipments still carry the old `component_packaging` / `packaging_type` enums and
 * free text; when they are repointed at this table, they join the same check.
 *
 * Raw `pg` on purpose, matching migrate.ts and the other seeds.
 */

type SeedPackaging = {
  name: string;
  description: string;
};

/**
 * The list. Six forms to start; the rarer ones (cut tape, partial reel, bulk, carton, pallet,
 * roll, jar) and the shipping-side ones (anti-static bag, foam insert box, blister tray) are added
 * here when they are needed — which is the point of a seed script.
 *
 * Names are singular and the CODE is derived from the name, so a name cannot be corrected later
 * without leaving its code behind: `pkg-reel` stays `pkg-reel` whatever the row is renamed to.
 */
const PACKAGINGS: readonly SeedPackaging[] = [
  {
    name: 'Reel',
    description:
      'Circular carrier that holds and dispenses components, the usual form for SMT parts.',
  },
  {
    name: 'Tray',
    description:
      'Rigid tray holding and organising components — ICs, connectors and larger parts.',
  },
  {
    name: 'Tube',
    description:
      'Long protective container for storing and transporting ICs and semiconductors.',
  },
  {
    name: 'Bag',
    description: 'Flexible container for loose components or material.',
  },
  {
    name: 'Box',
    description: 'Rigid container for storing and transporting components or material.',
  },
  {
    name: 'Strip',
    description: 'A continuous strip holding several components in sequence.',
  },
];

/**
 * Every form the list would drop, and why one might have to stay: staff added it, or something
 * already names it. `containers.container_type_id` is `restrict`, so deleting a named one would
 * fail as a constraint violation nobody can read — this turns it into a line in the log instead.
 */
const STRAYS_SQL = `
  SELECT p.code,
         p.created_by_membership_id IS NOT NULL AS "staffCreated",
         (EXISTS (SELECT 1 FROM catalogue_requests r WHERE r.packaging_id = p.id)
          OR EXISTS (SELECT 1 FROM containers c WHERE c.container_type_id = p.id)) AS referenced
  FROM global_packagings p
  WHERE NOT (p.code = ANY($1::text[]))
  ORDER BY p.code
`;

const UPSERT_SQL = `
  INSERT INTO global_packagings (code, name, symbol, description, status)
  SELECT s.code, s.name, s.symbol, s.description, 'active'::packaging_status
  FROM unnest($1::text[], $2::text[], $3::text[], $4::text[])
    AS s(code, name, symbol, description)
  ON CONFLICT (code) DO UPDATE SET
    name        = EXCLUDED.name,
    symbol      = EXCLUDED.symbol,
    description = EXCLUDED.description,
    updated_at  = now()
`;

async function main(): Promise<void> {
  const codes = PACKAGINGS.map((p) => packagingCodeOf(p.name));

  const duplicate = codes.find((code, i) => codes.indexOf(code) !== i);
  if (duplicate) {
    // Two names that slug alike ('Cut Tape' and 'Cut-tape') would silently become one row.
    throw new Error(`Two packagings in the list derive the same code: ${duplicate}`);
  }

  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  const client = await pool.connect();
  try {
    // All of it or none: a half-applied list is worse than the old one, because the row that
    // failed is the one nobody notices.
    await client.query('BEGIN');

    // Left in place rather than deleted: a form staff added on the platform, and one a container
    // or an approved request already names. Reported, because a list that differs from this file
    // is worth knowing about — but neither is a mistake.
    const kept = (
      await client.query<{ code: string; staffCreated: boolean; referenced: boolean }>(
        STRAYS_SQL,
        [codes],
      )
    ).rows.filter((r) => r.staffCreated || r.referenced);

    if (kept.length > 0) {
      logger.warn({ kept }, 'packagings outside the seed list were left in place');
    }

    // Strays go FIRST: a removed row can still hold the name a new one wants, and the unique index
    // is on the name as well as the code. Only the seed's own, unreferenced rows go.
    const removed = (
      await client.query<{ code: string }>(
        `DELETE FROM global_packagings p
          WHERE NOT (p.code = ANY($1::text[]))
            AND p.created_by_membership_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM catalogue_requests r WHERE r.packaging_id = p.id)
            AND NOT EXISTS (SELECT 1 FROM containers c WHERE c.container_type_id = p.id)
          RETURNING p.code`,
        [codes],
      )
    ).rows.map((r) => r.code);

    await client.query(UPSERT_SQL, [
      codes,
      PACKAGINGS.map((p) => p.name),
      PACKAGINGS.map((p) => packagingSymbolOf(p.name)),
      PACKAGINGS.map((p) => p.description),
    ]);

    await client.query('COMMIT');

    logger.info(
      {
        packagings: PACKAGINGS.length,
        deleted: removed.length,
        removed,
        kept: kept.length,
      },
      'packaging list seeded',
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
  logger.fatal({ err }, 'packaging seed failed');
  process.exit(1);
});
