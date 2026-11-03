import pg from 'pg';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { mslCodeOf } from '../../features/msl/msl.code.js';

/**
 * CLI: load the moisture sensitivity levels into `global_msl_levels`.
 *   npm run db:seed-msl-levels
 *
 * The third of these lists, after the units and the packagings, and seeded the same way — in a
 * script rather than a migration, because a catalogue changes and a migration is frozen history.
 *
 * What is different here: **the set is not ours.** J-STD-020 classifies a part into a level and
 * J-STD-033 gives the floor life below, at the standard's conditions (≤30 °C / 60% RH). So this
 * file is a transcription, not a decision, and it changes only when the standard does.
 *
 * Idempotent, with the same two rules as the other seeds:
 *   - a level in the list is inserted, or its floor life and description are brought back in line
 *     with it. Its STATUS is left alone — withdrawing a level is a decision staff made;
 *   - a level that has LEFT the list is deleted, but only if the SEED created it
 *     (`created_by_membership_id IS NULL`). One the platform added is theirs.
 *
 * **One guard is still missing, deliberately.** Nothing references a level yet. When `components`
 * points at this table, this script needs the reference check `seed-units.ts` has — refuse to
 * delete a level anything names — before it is run anywhere again.
 */

type SeedLevel = {
  name: string;
  floorLife: string;
  description: string;
};

/**
 * The nine rows. Eight are the standard's levels; the ninth is the answer for a part the standard
 * does not classify.
 *
 * **'Not Applicable' is a row rather than a null on purpose.** DigiKey returns it for real parts,
 * and it means *this part has no moisture sensitivity* — which is not *we do not know yet*.
 * Collapsing the two into a null is what leaves somebody at the gate unable to tell a
 * through-hole resistor from an unclassified BGA.
 */
const LEVELS: readonly SeedLevel[] = [
  {
    name: 'MSL 1',
    floorLife: 'Unlimited at ≤30 °C / 85% RH',
    description: 'Not moisture sensitive: no dry storage, no bake, no floor-life clock.',
  },
  {
    name: 'MSL 2',
    floorLife: '1 year',
    description: 'A year on the floor once the bag is opened, at ≤30 °C / 60% RH.',
  },
  {
    name: 'MSL 2A',
    floorLife: '4 weeks',
    description: 'Four weeks on the floor once the bag is opened.',
  },
  {
    name: 'MSL 3',
    floorLife: '168 hours (7 days)',
    description: 'A week on the floor — the most common level for plastic packages.',
  },
  {
    name: 'MSL 4',
    floorLife: '72 hours',
    description: 'Three days on the floor once the bag is opened.',
  },
  {
    name: 'MSL 5',
    floorLife: '48 hours',
    description: 'Two days on the floor once the bag is opened.',
  },
  {
    name: 'MSL 5A',
    floorLife: '24 hours',
    description: 'One day on the floor once the bag is opened.',
  },
  {
    name: 'MSL 6',
    floorLife: 'Bake before use, then reflow within the time on the label',
    description:
      'No floor life at all: the part is baked immediately before use, and reflowed within the ' +
      'window the label states.',
  },
  {
    name: 'Not Applicable',
    floorLife: 'Not applicable',
    description:
      'The part is not classified for moisture sensitivity — a through-hole part, a connector, ' +
      'a mechanical item. Different from unknown, which is an empty level.',
  },
];

const UPSERT_SQL = `
  INSERT INTO global_msl_levels (code, name, floor_life, description, status)
  SELECT s.code, s.name, s.floor_life, s.description, 'active'::msl_level_status
  FROM unnest($1::text[], $2::text[], $3::text[], $4::text[])
    AS s(code, name, floor_life, description)
  ON CONFLICT (code) DO UPDATE SET
    floor_life  = EXCLUDED.floor_life,
    description = EXCLUDED.description,
    updated_at  = now()
`;

async function main(): Promise<void> {
  const codes = LEVELS.map((level) => mslCodeOf(level.name));

  const duplicate = codes.find((code, i) => codes.indexOf(code) !== i);
  if (duplicate) {
    throw new Error(`Two levels in the list derive the same code: ${duplicate}`);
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

    // Strays go FIRST: a removed row can still hold the name a new one wants, and the unique index
    // is on the name as well as the code. Only the seed's own rows go.
    const removed = (
      await client.query<{ code: string }>(
        `DELETE FROM global_msl_levels
          WHERE NOT (code = ANY($1::text[])) AND created_by_membership_id IS NULL
          RETURNING code`,
        [codes],
      )
    ).rows.map((row) => row.code);

    await client.query(UPSERT_SQL, [
      codes,
      LEVELS.map((level) => level.name),
      LEVELS.map((level) => level.floorLife),
      LEVELS.map((level) => level.description),
    ]);

    await client.query('COMMIT');

    logger.info(
      { levels: LEVELS.length, deleted: removed.length, removed },
      'moisture sensitivity levels seeded',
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
  logger.fatal({ err }, 'MSL seed failed');
  process.exit(1);
});
