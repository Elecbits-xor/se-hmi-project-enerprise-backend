/**
 * OBSOLETE, AND KEPT ONLY AS A RECORD. The columns this reads —
 * `inventory_item_packagings.stock` and the `inventory_items` table itself — no longer exist:
 * the table is now `materials` and the column was dropped once the ledger replaced it. Its
 * output is already committed at `migrations/legacy-stock-export.json`, which is the only
 * surviving copy of those 36 rows. Running it now will fail on a missing relation.
 *
 * Export the pre-ledger stock figures before the column that holds them is dropped.
 *
 * `inventory_item_packagings.stock` was the entire quantity model — one unitless integer per
 * (part, form), with no bin, no lot and no quality state. Migration 0123 drops it, and those
 * numbers CANNOT be migrated faithfully because nothing records where the material is.
 *
 * Rather than decide that for somebody, this writes them out verbatim. Turning a row into an
 * `opening_balance` posting afterwards is a deliberate act with a bin attached, not a silent
 * side-effect of a schema change — and a number nobody can produce again is the one thing a
 * migration must not take with it.
 *
 * Writes JSON to the path given by `--out`, defaulting beside the migrations.
 */
import { writeFileSync } from 'node:fs';
import { createDbClient } from '../db/client.js';
import { logger } from '../config/logger.js';

const outArg = process.argv.indexOf('--out');
const outPath =
  outArg !== -1 ? process.argv[outArg + 1] : 'migrations/legacy-stock-export.json';

const run = async (): Promise<void> => {
  const db = createDbClient();
  try {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT p.id            AS packaging_row_id,
              p.org_id,
              p.inventory_item_id,
              i.internal_part_number,
              i.mpn,
              i.description,
              p.packaging::text AS packaging_form,
              p.stock,
              p.currency,
              o.name           AS org_name
         FROM inventory_item_packagings p
         JOIN inventory_items i ON i.id = p.inventory_item_id
         JOIN organizations o ON o.id = p.org_id
        WHERE p.stock > 0
        ORDER BY o.name, i.internal_part_number`,
    );

    const total = rows.reduce((sum, r) => sum + Number(r.stock ?? 0), 0);
    writeFileSync(
      outPath,
      `${JSON.stringify({ exportedAt: new Date().toISOString(), rows: rows.length, totalUnits: total, stock: rows }, null, 2)}\n`,
    );
    logger.info(
      { rows: rows.length, totalUnits: total, outPath },
      'legacy stock exported',
    );
  } finally {
    await db.close();
  }
};

await run();
