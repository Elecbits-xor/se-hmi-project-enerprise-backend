import { and, desc, eq, ne, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { orders, shipments, type ShipmentRow } from '../../db/schema/index.js';

/**
 * The admin home's own reads — only the consignment questions no module answers.
 *
 * Shipments are otherwise read per order, and the vendor overview counts only the seller
 * side. The console is both ends of the order, so ready and delayed have to be counted
 * where this org is the buyer or the seller. The denormalized `org_id` / `seller_org_id`
 * on the shipment are those two ends.
 */

/** A late consignment for the exceptions list — the fields its row renders and links with. */
export type DelayedShipmentRow = {
  id: string;
  orderId: string;
  shipmentNumber: string;
  orderNumber: string;
  status: ShipmentRow['status'];
  carrier: string | null;
  /** Which end this org is on. Seller wins if a row ever named the org twice. */
  side: 'buyer' | 'seller';
  updatedAt: Date;
};

export const createAdminOverviewRepository = (db: DbClient) => ({
  /**
   * Ready to leave, and flagged delayed, in one pass. `delayed` is the tracking flag as
   * recorded, not an ETA comparison: the expected date is optional, so "past its ETA" would
   * skip every consignment that never had one. A cancelled consignment is left out of the
   * delayed figure, because the exceptions list leaves it out too — the number and the rows
   * have to be about the same boxes.
   */
  countShipments: async (
    orgId: string,
  ): Promise<{ readyToDispatch: number; delayed: number }> => {
    const [row] = await db.orm
      .select({
        readyToDispatch: sql<number>`count(*) filter (where ${shipments.status} = 'ready_to_dispatch')::int`,
        delayed: sql<number>`count(*) filter (where ${shipments.trackingStatus} = 'delayed' and ${shipments.status} <> 'cancelled')::int`,
      })
      .from(shipments)
      .where(or(eq(shipments.orgId, orgId), eq(shipments.sellerOrgId, orgId)));
    return row;
  },

  /**
   * The most recently touched delayed consignments. Cancelled ones are left out: a cancelled
   * consignment released its allocation and is not something anyone still has to chase.
   */
  listDelayedShipments: async (
    orgId: string,
    limit: number,
  ): Promise<DelayedShipmentRow[]> =>
    db.orm
      .select({
        id: shipments.id,
        orderId: shipments.orderId,
        shipmentNumber: shipments.shipmentNumber,
        orderNumber: orders.orderNumber,
        status: shipments.status,
        carrier: shipments.carrier,
        side: sql<
          'buyer' | 'seller'
        >`CASE WHEN ${shipments.sellerOrgId} = ${orgId} THEN 'seller' ELSE 'buyer' END`,
        updatedAt: shipments.updatedAt,
      })
      .from(shipments)
      .innerJoin(orders, eq(orders.id, shipments.orderId))
      .where(
        and(
          or(eq(shipments.orgId, orgId), eq(shipments.sellerOrgId, orgId)),
          eq(shipments.trackingStatus, 'delayed'),
          ne(shipments.status, 'cancelled'),
        ),
      )
      .orderBy(desc(shipments.updatedAt), desc(shipments.id))
      .limit(limit),
});

export type AdminOverviewRepository = ReturnType<typeof createAdminOverviewRepository>;
