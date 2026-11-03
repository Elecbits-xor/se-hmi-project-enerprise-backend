import pg from 'pg';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { uomCodeOf } from '../../features/uom/uom.code.js';
import type { UomCategory } from '../../shared/constants/constants.js';

/**
 * CLI: load the platform's unit-of-measure list into `global_uoms`.
 *   npm run db:seed-units
 *
 * The list below is the source of truth, the same way `permission-seed.json` is for permissions.
 * It lives in a script rather than in a migration because a catalogue changes: a migration is
 * frozen history that cannot be corrected, cannot be re-run, and would hand a fresh database
 * whatever the list happened to be on the day it was written. (Migration `0108` did seed an earlier
 * list — this script supersedes it, and re-running fixes any database still holding that one.)
 *
 * Idempotent, and safe to run on every deploy:
 *   - a unit is matched by its CODE, which is derived from its name (`uomCodeOf`) exactly as the
 *     API derives it, so the seed and a unit created through the platform cannot disagree;
 *   - a unit in the list is inserted, or its name, symbol, category and description are brought
 *     back in line with it. Its STATUS is not touched: retiring a unit is a decision staff made on
 *     the platform, and a deploy step must not quietly switch it back on;
 *   - a unit NOT in the list is deleted — the list is the source of truth, not a starting point —
 *     but only if the SEED created it (`created_by_membership_id IS NULL`). A unit staff added through the
 *     platform is theirs, not this file's, and is left in place and reported. So is one that an
 *     org's REQUEST points at: that request records what it became and must stay readable.
 *
 * **It rewrites the list, so it is a platform action, not a per-environment convenience.** Once
 * quotes, orders and receipts name a unit, deleting one would orphan those lines: from that point
 * this script must only ever ADD (see the guard below, which fails rather than deleting a unit that
 * anything references).
 *
 * Raw `pg` on purpose, matching migrate.ts and the other seeds: a data load must not depend on the
 * ORM it may outlive.
 *
 * Packaging (reel, tray, tube, bag, box, strip) is deliberately NOT here. A packaging is not a unit
 * — a box is not an amount — and it gets its own table and its own seed.
 */

type SeedUnit = {
  name: string;
  symbol: string;
  category: UomCategory;
  description: string;
};

/**
 * The list. Names are British (Metre, Litre) and singular, because the CODE is derived from the
 * name and never changes afterwards — `uom-metre` cannot be renamed into `uom-meter` later.
 *
 * Symbols are stored and compared exactly as typed: `L` for litre is deliberate (a lower-case `l`
 * reads as the digit 1 — "5 l" looks like "51"; BIPM allows both and print and ERP systems use
 * `L`), and every other symbol is lower-case.
 */
const UNITS: readonly SeedUnit[] = [
  // --- What a count counts
  {
    name: 'Pieces',
    symbol: 'pcs',
    category: 'quantity',
    description: 'Individual physical items or components.',
  },
  {
    name: 'Numbers',
    symbol: 'nos',
    category: 'quantity',
    description:
      'A count of individual items; the usual wording in Indian manufacturing.',
  },
  {
    name: 'Each',
    symbol: 'ea',
    category: 'quantity',
    description:
      'One individual item — the international equivalent of Numbers / Pieces.',
  },
  {
    name: 'Lot',
    symbol: 'lot',
    category: 'quantity',
    description:
      'A one-off charge or a batch priced as a whole: NRE, tooling, setup, or a production batch bought together.',
  },
  {
    name: 'Pair',
    symbol: 'pair',
    category: 'quantity',
    description: 'Two matching items counted as one.',
  },
  {
    name: 'Panel',
    symbol: 'pnl',
    category: 'quantity',
    description:
      'A manufactured PCB panel holding several boards. How many differs per design, so panels and boards are not interchangeable counts.',
  },
  {
    name: 'Set',
    symbol: 'set',
    category: 'set',
    description: 'A predefined group of items supplied or used together.',
  },
  {
    name: 'Kit',
    symbol: 'kit',
    category: 'set',
    description:
      'A collection of parts supplied together for one purpose (a fixing kit, a spares kit).',
  },

  // --- Length
  {
    name: 'Millimetre',
    symbol: 'mm',
    category: 'length',
    description: 'The working unit for board dimensions, component sizes and clearances.',
  },
  {
    name: 'Centimetre',
    symbol: 'cm',
    category: 'length',
    description: 'Larger dimensions, where millimetres would be unwieldy.',
  },
  {
    name: 'Metre',
    symbol: 'm',
    category: 'length',
    description: 'Cable, wire, sleeving and anything else bought by the running length.',
  },
  {
    name: 'Mil',
    symbol: 'mil',
    category: 'length',
    description:
      'A thousandth of an INCH (0.001 in = 25.4 µm), also called a thou — how PCB track width, spacing and clearance are specified. Not a millilitre.',
  },
  {
    name: 'Inch',
    symbol: 'in',
    category: 'length',
    description: 'Imperial dimensions — board sizes and pitches in US drawings.',
  },
  {
    name: 'Micrometre',
    symbol: 'µm',
    category: 'length',
    description:
      'A thousandth of a millimetre — plating, surface finish and copper thickness.',
  },

  // --- Weight
  {
    name: 'Gram',
    symbol: 'g',
    category: 'weight',
    description: 'Solder paste, flux and other material bought by weight.',
  },
  {
    name: 'Kilogram',
    symbol: 'kg',
    category: 'weight',
    description: 'Bulk material bought by weight.',
  },
  {
    name: 'Ounce',
    symbol: 'oz',
    category: 'weight',
    description:
      'The avoirdupois ounce (28.35 g). PCB copper is quoted in ounces per SQUARE FOOT, where 1 oz is about 35 µm of copper — that is an area density, not this unit, so record copper thickness in µm.',
  },

  // --- Volume and time
  {
    name: 'Litre',
    symbol: 'L',
    category: 'volume',
    description: 'Cleaning solvent, chemicals and other liquids.',
  },
  {
    name: 'Hour',
    symbol: 'hr',
    category: 'time',
    description: 'Engineering, NRE, rework and machine time.',
  },
];

/**
 * Every unit the list would delete, and whether anything still points at it.
 *
 * An approved catalogue request and a container's capacity are the only references today; once
 * quotes, orders and receipts name a unit there will be more, and this query is where they must be
 * added — a reference the query does not know about becomes a constraint violation nobody can read.
 * It is deliberately written as
 * "which strays are referenced" rather than "delete and hope": a seed that can orphan an order line
 * is a seed nobody can safely run on production.
 */
const STRAYS_SQL = `
  SELECT u.code,
         u.name,
         u.created_by_membership_id IS NOT NULL AS "staffCreated",
         (EXISTS (SELECT 1 FROM catalogue_requests r WHERE r.uom_id = u.id)
          OR EXISTS (SELECT 1 FROM containers c WHERE c.capacity_uom_id = u.id)) AS referenced
  FROM global_uoms u
  WHERE NOT (u.code = ANY($1::text[]))
  ORDER BY u.code
`;

const UPSERT_SQL = `
  INSERT INTO global_uoms (code, name, symbol, category, description, status)
  SELECT s.code, s.name, s.symbol, s.category, s.description, 'active'::uom_status
  FROM unnest($1::text[], $2::text[], $3::text[], $4::uom_category[], $5::text[])
    AS s(code, name, symbol, category, description)
  ON CONFLICT (code) DO UPDATE SET
    name        = EXCLUDED.name,
    symbol      = EXCLUDED.symbol,
    category    = EXCLUDED.category,
    description = EXCLUDED.description,
    updated_at  = now()
`;

async function main(): Promise<void> {
  const codes = UNITS.map((u) => uomCodeOf(u.name));

  const duplicate = codes.find((code, i) => codes.indexOf(code) !== i);
  if (duplicate) {
    // Two names that slug alike ('Nos' and 'Nos.') would silently become one row.
    throw new Error(`Two units in the list derive the same code: ${duplicate}`);
  }

  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  const client = await pool.connect();
  try {
    // All of it or none: a half-applied list is worse than the old one, because the row that failed
    // is the one nobody notices.
    await client.query('BEGIN');

    const strays = (
      await client.query<{
        code: string;
        name: string;
        staffCreated: boolean;
        referenced: boolean;
      }>(STRAYS_SQL, [codes])
    ).rows;

    // Left in place rather than deleted: a unit staff added on the platform, and one an approved
    // request points at. Reported, because a list that differs from this file is worth knowing
    // about — but not fatal, since neither is a mistake.
    const kept = strays.filter((s) => s.staffCreated || s.referenced);
    if (kept.length > 0) {
      logger.warn({ kept }, 'units outside the seed list were left in place');
    }

    // Strays go FIRST. A removed unit can still hold the name or symbol a new one wants — the old
    // 'Nos' printed `nos`, which 'Numbers' now prints — and the unique constraints are on the name
    // and symbol, not only on the code, so the insert would collide.
    const deleted = strays
      .filter((s) => !s.staffCreated && !s.referenced)
      .map((s) => s.code);
    if (deleted.length > 0) {
      await client.query(`DELETE FROM global_uoms WHERE code = ANY($1::text[])`, [
        deleted,
      ]);
    }

    await client.query(UPSERT_SQL, [
      codes,
      UNITS.map((u) => u.name),
      UNITS.map((u) => u.symbol),
      UNITS.map((u) => u.category),
      UNITS.map((u) => u.description),
    ]);

    await client.query('COMMIT');

    logger.info(
      {
        units: UNITS.length,
        deleted: deleted.length,
        removed: deleted,
        kept: kept.length,
      },
      'unit of measure list seeded',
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
  logger.fatal({ err }, 'unit seed failed');
  process.exit(1);
});
