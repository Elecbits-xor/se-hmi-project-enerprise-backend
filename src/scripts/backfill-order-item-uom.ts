import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

/**
 * CLI: fill `order_items.uom` and `order_items.packaging` from what the rows already imply.
 *   npx tsx src/scripts/backfill-order-item-uom.ts -- --apply   (omit --apply for a dry run)
 *
 * RUN IT BETWEEN THE TWO MIGRATIONS (see docs/44):
 *   0197 adds the two jsonb columns  ->  THIS SCRIPT  ->  0198 drops `order_items.unit`.
 *
 * Run it before 0197 and the columns do not exist; run it after 0198 and the unit it reads from
 * is gone. Both fail loudly rather than quietly doing nothing.
 *
 * WHAT IT WRITES
 *
 *   `uom`        — the catalogue snapshot for the unit the row already names. Every checkout
 *                  wrote the literal 'NoS', so in practice this is one row of `global_uoms`
 *                  applied to every line. Anything else is REPORTED and left alone: there is no
 *                  honest mapping from free text nobody validated to a catalogue row, and a
 *                  guess here would be frozen onto a commercial document.
 *
 *   `packaging`  — for component-sourcing lines only, copied from the offer the line was billed
 *                  from (`ref_type = 'bom_quote_offer'`). The other three services quote a job
 *                  rather than a packaged part and correctly keep null.
 *
 * Idempotent: both updates skip rows that already have a value, so a second run finds nothing.
 *
 * Raw `pg` on purpose, matching the other scripts: a data migration must not depend on the ORM
 * it may outlive.
 */

/** What checkout has always written, and the catalogue row it means. */
const LEGACY_UNIT = 'NoS';
const DEFAULT_UOM_CODE = 'uom-numbers';

const UNITS_SQL = `
  SELECT COALESCE(unit, '(null)') AS unit, COUNT(*)::int AS lines
  FROM order_items
  WHERE uom IS NULL
  GROUP BY 1
  ORDER BY 2 DESC
`;

/** The snapshot shape every quote freezes — id, code, name, symbol, category. */
const UOM_SQL = `
  SELECT jsonb_build_object(
           'id', id::text, 'code', code, 'name', name,
           'symbol', symbol, 'category', category
         ) AS snapshot
  FROM global_uoms
  WHERE code = $1 AND status = 'active'
`;

const APPLY_UOM_SQL = `
  UPDATE order_items
  SET uom = $1::jsonb
  WHERE uom IS NULL AND unit = $2
`;

/*
 * The offer's own packaging snapshot, carried onto the line it paid for. Matched through
 * `ref_id`, which checkout already set to the offer — no second lookup of what was billed.
 */
const APPLY_PACKAGING_SQL = `
  UPDATE order_items oi
  SET packaging = o.packaging
  FROM bom_quote_offers o
  WHERE o.id = oi.ref_id
    AND oi.ref_type = 'bom_quote_offer'
    AND oi.packaging IS NULL
    AND o.packaging IS NOT NULL
`;

/** What migration 0198 will discard — reported so the loss is seen before it happens. */
const SHIPMENT_PACKAGING_SQL = `
  SELECT packaging, COUNT(*)::int AS items
  FROM shipment_items
  WHERE packaging IS NOT NULL
  GROUP BY 1
  ORDER BY 2 DESC
`;

async function main(): Promise<void> {
  const isApply = process.argv.includes('--apply');
  const pool = new pg.Pool({ connectionString: env.databaseUrl, ssl: env.ssl });
  const client = await pool.connect();

  try {
    const { rows: uomRows } = await client.query<{ snapshot: unknown }>(UOM_SQL, [
      DEFAULT_UOM_CODE,
    ]);
    const snapshot = uomRows[0]?.snapshot;
    if (!snapshot) {
      // The catalogue is seeded by `db:seed-units`. Without the row there is nothing to write.
      throw new Error(`global_uoms has no active '${DEFAULT_UOM_CODE}' — seed it first`);
    }

    const { rows: units } = await client.query<{ unit: string; lines: number }>(
      UNITS_SQL,
    );
    for (const row of units) {
      const mappable = row.unit === LEGACY_UNIT;
      logger[mappable ? 'info' : 'warn'](
        { unit: row.unit, lines: row.lines, mappable },
        mappable ? 'order lines to snapshot' : 'order lines carry an unmappable unit',
      );
    }

    const { rows: shipmentPackaging } = await client.query<{
      packaging: string;
      items: number;
    }>(SHIPMENT_PACKAGING_SQL);
    for (const row of shipmentPackaging) {
      logger.warn(
        { packaging: row.packaging, shipmentItems: row.items },
        'shipment_items.packaging text will be dropped by 0198 — the form is re-entered at dispatch',
      );
    }

    if (!isApply) {
      logger.info(
        { wouldSnapshot: units.find((u) => u.unit === LEGACY_UNIT)?.lines ?? 0 },
        'dry run — re-run with --apply to write',
      );
      return;
    }

    await client.query('BEGIN');
    const uom = await client.query(APPLY_UOM_SQL, [snapshot, LEGACY_UNIT]);
    const packaging = await client.query(APPLY_PACKAGING_SQL);
    await client.query('COMMIT');

    logger.info(
      { uomWritten: uom.rowCount ?? 0, packagingWritten: packaging.rowCount ?? 0 },
      'order line unit and packaging snapshots written',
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
  logger.fatal({ err }, 'order item uom backfill failed');
  process.exit(1);
});
