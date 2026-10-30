import { db } from '../db/index.js';
import { logger } from '../config/logger.js';
import {
  issueStockForShipment,
  type ShippedLine,
} from '../features/stock/stock.shipment.js';

/**
 * CLI: take stock out for consignments dispatched before dispatch did it.
 *   npx tsx src/scripts/backfill-shipment-stock.ts -- --shipment SHP/2026-27/0062 --apply
 *   npx tsx src/scripts/backfill-shipment-stock.ts -- --all --apply
 * Omit --apply for a dry run. One of --shipment (repeatable) or --all is required: correcting a
 * consignment changes its vendor's stock, so which vendors' shelves move is chosen, not assumed.
 *
 * A vendor's dispatch now takes its stocked parts off the shelf and uses the project's reservation
 * first. Consignments that left before that still count their goods as on hand, and their
 * reservations as held. This posts, for every consignment that went out (dispatched, delivered or
 * received) and has no stock posting yet, exactly what its dispatch would post today.
 *
 * Through `DbClient` and the same `issueStockForShipment` the dispatch calls, unlike the raw-`pg`
 * scripts, so a corrected consignment follows the one implementation of the rule — oldest expiry
 * first, never an expired lot, never another project's reservation — instead of a copy.
 *
 * One transaction, each consignment in its own savepoint, oldest dispatch first: a consignment the
 * shelf can no longer cover (the stock was used elsewhere since) is REPORTED and skipped rather
 * than driving a balance negative, and the rest still go through. A dry run does all of it and
 * rolls back, so what it reports is exactly what --apply would write.
 *
 * Idempotent: a consignment with a posting is not selected again, and the posting itself is keyed
 * to the consignment. A returned consignment is left alone — it went and came back.
 */

const PENDING_SQL = `
  SELECT s.id, s.shipment_number, s.seller_org_id, s.project_id, s.status::text AS status,
         s.dispatched_by_membership_id
    FROM shipments s
   WHERE s.status IN ('dispatched', 'delivered', 'received')
     AND ($1::text[] IS NULL OR s.shipment_number = ANY($1::text[]))
     AND NOT EXISTS (
       SELECT 1 FROM stock_transactions t
        WHERE t.org_id = s.seller_org_id
          AND t.source_type = 'shipment'
          AND t.source_id = s.id
     )
   ORDER BY s.dispatched_at NULLS LAST, s.id`;

const LINES_SQL = `
  SELECT si.id AS shipment_item_id, si.quantity, si.shipped_mpn_or_name,
         oi.name, oi.service_type::text AS service_type, oi.metadata
    FROM shipment_items si
    JOIN order_items oi ON oi.id = si.order_item_id
   WHERE si.shipment_id = $1
   ORDER BY si.created_at, si.id`;

// What a consignment's posting took, by item, for the report.
const TAKEN_SQL = `
  SELECT m.material_code, -SUM(mv.quantity)::int AS quantity
    FROM stock_transactions t
    JOIN stock_movements mv ON mv.transaction_id = t.id AND mv.org_id = t.org_id
    JOIN materials m ON m.id = mv.material_id AND m.org_id = mv.org_id
   WHERE t.org_id = $1 AND t.source_type = 'shipment' AND t.source_id = $2
   GROUP BY m.material_code
   ORDER BY m.material_code`;

// A consignment needs SOMEONE on the posting; the dispatcher if known, else any member of the org.
const FALLBACK_MEMBER_SQL = `SELECT id FROM memberships WHERE org_id = $1 ORDER BY created_at LIMIT 1`;

type Pending = {
  id: string;
  shipment_number: string;
  seller_org_id: string;
  project_id: string | null;
  status: string;
  dispatched_by_membership_id: string | null;
};

/** Thrown to roll a dry run back after it has done all its work. */
class DryRun extends Error {}

/** Every value given after a repeated flag: `--shipment A --shipment B` -> [A, B]. */
const valuesOf = (flag: string): string[] =>
  process.argv.flatMap((arg, index) =>
    arg === flag && process.argv[index + 1] ? [process.argv[index + 1]!] : [],
  );

async function main(): Promise<void> {
  const isApply = process.argv.includes('--apply');
  const shipmentNumbers = valuesOf('--shipment');
  const isAll = process.argv.includes('--all');
  if (shipmentNumbers.length === 0 && !isAll) {
    logger.error(
      'Name the consignments with --shipment <number> (repeatable), or pass --all',
    );
    process.exit(1);
  }
  let posted = 0;
  let skipped = 0;
  let nothingStocked = 0;

  try {
    await db.transaction(async (tx) => {
      const pending = await tx.query<Pending>(PENDING_SQL, [
        isAll ? null : shipmentNumbers,
      ]);
      logger.info({ consignments: pending.length }, 'consignments with no stock posting');

      for (const shipment of pending) {
        const lines = await tx.query<{
          shipment_item_id: string;
          quantity: number;
          shipped_mpn_or_name: string | null;
          name: string;
          service_type: string | null;
          metadata: unknown;
        }>(LINES_SQL, [shipment.id]);
        const membershipId =
          shipment.dispatched_by_membership_id ??
          (
            await tx.query<{ id: string }>(FALLBACK_MEMBER_SQL, [shipment.seller_org_id])
          )[0]?.id;
        if (!membershipId) {
          skipped += 1;
          logger.warn(
            { shipment: shipment.shipment_number },
            'skipped: the vendor org has no members',
          );
          continue;
        }

        await tx.query('SAVEPOINT shipment_stock');
        try {
          await issueStockForShipment(tx, {
            vendorOrgId: shipment.seller_org_id,
            projectId: shipment.project_id,
            shipmentId: shipment.id,
            shipmentNumber: shipment.shipment_number,
            membershipId,
            lines: lines.map(
              (line): ShippedLine => ({
                shipmentItemId: line.shipment_item_id,
                quantity: line.quantity,
                shippedMpnOrName: line.shipped_mpn_or_name,
                name: line.name,
                serviceType: line.service_type as ShippedLine['serviceType'],
                metadata: line.metadata,
              }),
            ),
          });
          await tx.query('RELEASE SAVEPOINT shipment_stock');

          const taken = await tx.query<{ material_code: string; quantity: number }>(
            TAKEN_SQL,
            [shipment.seller_org_id, shipment.id],
          );
          if (taken.length === 0) {
            nothingStocked += 1;
            continue;
          }
          posted += 1;
          logger.info(
            {
              shipment: shipment.shipment_number,
              status: shipment.status,
              taken: taken.map((row) => `${row.material_code} x${row.quantity}`),
            },
            isApply ? 'stock taken out' : 'would take stock out',
          );
        } catch (err) {
          await tx.query('ROLLBACK TO SAVEPOINT shipment_stock');
          skipped += 1;
          const reason = err instanceof Error ? err.message : String(err);
          logger.warn(
            { shipment: shipment.shipment_number, reason },
            'skipped: the shelf cannot cover it now',
          );
        }
      }

      logger.info(
        { posted, skipped, nothingStocked },
        isApply ? 'shipment stock backfilled' : 'dry run — re-run with --apply to write',
      );
      if (!isApply) throw new DryRun();
    });
  } catch (err) {
    if (!(err instanceof DryRun)) throw err;
  } finally {
    await db.close();
  }
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'Shipment stock backfill failed');
  process.exit(1);
});
