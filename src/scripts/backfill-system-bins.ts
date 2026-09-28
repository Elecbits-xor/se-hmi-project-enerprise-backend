/**
 * Give every existing warehouse the system bins it now needs.
 *
 * `stock_positions.bin_id` is NOT NULL, so a warehouse with no bins can accept no delivery — and
 * every warehouse created before this landed has none. New warehouses get theirs in the same
 * transaction that creates them (see facilities.repository); this is the one-off for the ones
 * that already exist.
 *
 * Idempotent: `uq_bins_warehouse_system_purpose` is partial on `is_system_default`, so a second
 * run inserts nothing. Dry by default — pass `--apply` to write.
 */
import { createDbClient } from '../db/client.js';
import {
  createSystemBins,
  SYSTEM_BINS,
} from '../features/facilities/facilities.repository.js';
import { logger } from '../config/logger.js';

const apply = process.argv.includes('--apply');

const run = async (): Promise<void> => {
  const db = createDbClient();
  try {
    const warehouses = await db.query<{
      id: string;
      org_id: string;
      warehouse_code: string;
      existing: string;
    }>(
      `SELECT w.id, w.org_id, w.warehouse_code,
              (SELECT count(*)::text FROM bins b
                WHERE b.warehouse_id = w.id AND b.is_system_default = true) AS existing
         FROM warehouses w
        ORDER BY w.warehouse_code`,
    );

    /*
     * A warehouse is short whenever it holds FEWER system bins than the list defines, not only
     * when it holds none. Testing for zero meant a purpose added later never reached any
     * warehouse that already existed — which is how a new system bin silently never appears.
     */
    const missing = warehouses.filter((w) => Number(w.existing) < SYSTEM_BINS.length);
    logger.info(
      { warehouses: warehouses.length, missing: missing.length, apply },
      'system bin backfill',
    );

    if (!apply) {
      for (const w of missing)
        logger.info({ warehouse: w.warehouse_code }, 'would create bins');
      logger.info('dry run — pass --apply to write');
      return;
    }

    for (const w of missing) {
      // One transaction per warehouse: a failure on the tenth must not undo the first nine, and
      // each warehouse's bins are independent of every other's.
      await db.transaction(async (tx) => {
        await createSystemBins(tx, {
          id: w.id,
          orgId: w.org_id,
          warehouseCode: w.warehouse_code,
        });
      });
      logger.info({ warehouse: w.warehouse_code }, 'system bins created');
    }
    logger.info({ created: missing.length }, 'backfill complete');
  } finally {
    await db.close();
  }
};

await run();
