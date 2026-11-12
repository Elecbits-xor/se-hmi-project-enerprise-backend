import { and, desc, eq, gte, inArray, isNotNull, lt, ne, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { CURRENCIES, type Currency } from '../../shared/constants/constants.js';
import type { MoneyByCurrency } from './vendor-profile.schema.js';
import {
  orderInstallments,
  orders,
  poPiAgreements,
  rfqRecipients,
  shipments,
  type ShipmentRow,
} from '../../db/schema/index.js';

/**
 * The vendor overview's own reads — only what no module's repository already answers. The
 * counters and recent lists that ARE a module's list (RFQs, POs, orders, customers, inventory,
 * locations) are read through that module's repository by the service, so a number on the home
 * page is computed by the same query as the page it links to.
 *
 * Every read is bounded by the vendor's org: `seller_org_id` on orders and shipments,
 * `vendor_org_id` on PO/PI agreements and RFQ recipients.
 */

/**
 * Grouped money rows → the response shape, largest first.
 *
 * `currency` is `char(3)`, which pg pads to width, so it is trimmed before it becomes an enum
 * value — an untrimmed `'INR'` would still be three characters, but the column's type is what
 * guarantees that and not this code's assumption about it.
 *
 * A row in a currency we no longer bill is DROPPED rather than passed through: the response
 * types it as a `Currency`, and historical data outliving a constant is exactly the case where
 * returning a value the contract forbids is worse than omitting it.
 */
const toMoneyByCurrency = (
  rows: readonly { currency: string; total: number }[],
): MoneyByCurrency =>
  rows
    .map((row) => ({ currency: row.currency.trim().toUpperCase(), amount: row.total }))
    .filter((row): row is { currency: Currency; amount: number } =>
      (CURRENCIES as readonly string[]).includes(row.currency),
    )
    // Nothing to report reads as absent, not as a zero in some arbitrary currency.
    .filter((row) => row.amount > 0)
    .sort((a, b) => b.amount - a.amount);

/** One consignment for the home page's "recent shipments" — the fields its row renders. */
export type RecentShipmentRow = {
  id: string;
  orderId: string;
  shipmentNumber: string;
  orderNumber: string;
  status: ShipmentRow['status'];
  trackingStatus: ShipmentRow['trackingStatus'];
  carrier: string | null;
  trackingNumber: string | null;
  expectedDeliveryAt: Date | null;
};

/** A half-open `[from, to)` window, so a boundary instant belongs to exactly one period. */
export type Period = { from: Date; to: Date };

export const createVendorOverviewRepository = (db: DbClient) => ({
  /**
   * Σ `total_amount` over the vendor's open orders, in minor units. The order list returns a
   * page, not a sum, so the value behind the "Active orders" counter is its own aggregate —
   * over the same `seller_org_id` + `status = 'open'` filter the list is called with.
   */
  sumOpenOrderValueByCurrency: async (sellerOrgId: string): Promise<MoneyByCurrency> => {
    const rows = await db.orm
      .select({
        currency: orders.currency,
        // bigint arrives from pg as a string; the sum of paise totals is well inside 2^53.
        total: sql<number>`coalesce(sum(${orders.totalAmount}), 0)`.mapWith(Number),
      })
      .from(orders)
      .where(and(eq(orders.sellerOrgId, sellerOrgId), eq(orders.status, 'open')))
      // GROUPED, not summed flat. An order is billed in the currency it was quoted in, so one
      // SUM over the column would add dollars to rupees as though a dollar were a rupee.
      .groupBy(orders.currency);
    return toMoneyByCurrency(rows);
  },

  /**
   * The two dispatch counters in one pass over the vendor's shipments (served by
   * `idx_shipments_seller_status`). `delayed` is the tracking flag as recorded, not an ETA
   * comparison: the expected date is optional and vendor-entered, so "past its ETA" would
   * silently skip every consignment that never had one.
   */
  countShipments: async (
    sellerOrgId: string,
  ): Promise<{ readyToDispatch: number; delayed: number }> => {
    const [row] = await db.orm
      .select({
        readyToDispatch: sql<number>`count(*) filter (where ${shipments.status} = 'ready_to_dispatch')::int`,
        delayed: sql<number>`count(*) filter (where ${shipments.trackingStatus} = 'delayed')::int`,
      })
      .from(shipments)
      .where(eq(shipments.sellerOrgId, sellerOrgId));
    return row;
  },

  /**
   * The vendor's most recently touched consignments plus the total, for "View all (N)". There
   * is no vendor-wide shipment list to reuse — shipments are otherwise read per order.
   * Cancelled ones are left out: a cancelled consignment released its allocation and is not
   * something the vendor has to act on.
   */
  listRecentShipments: async (
    sellerOrgId: string,
    limit: number,
  ): Promise<{ rows: RecentShipmentRow[]; total: number }> => {
    const scope = and(
      eq(shipments.sellerOrgId, sellerOrgId),
      ne(shipments.status, 'cancelled'),
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: shipments.id,
          orderId: shipments.orderId,
          shipmentNumber: shipments.shipmentNumber,
          orderNumber: orders.orderNumber,
          status: shipments.status,
          trackingStatus: shipments.trackingStatus,
          carrier: shipments.carrier,
          trackingNumber: shipments.trackingNumber,
          expectedDeliveryAt: shipments.expectedDeliveryAt,
        })
        .from(shipments)
        .innerJoin(orders, eq(orders.id, shipments.orderId))
        .where(scope)
        .orderBy(desc(shipments.updatedAt), desc(shipments.id))
        .limit(limit),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(shipments)
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * The vendor's quotes decided in the period: how many they quoted (`submitted` or `accepted`)
   * and how many the customer accepted. Bucketed by the recipient's `updated_at` because it has
   * no quoted-at or accepted-at column: the last status write is the submission or the
   * acceptance, so it dates the outcome being counted.
   *
   * Known blur: a vendor that was accepted and then switched away from reverts to `submitted`,
   * so it counts as a quote that did not win — which is what it now is.
   */
  quoteStats: async (
    vendorOrgId: string,
    period: Period,
  ): Promise<{ quoted: number; won: number }> => {
    const [row] = await db.orm
      .select({
        quoted: sql<number>`count(*)::int`,
        won: sql<number>`count(*) filter (where ${rfqRecipients.status} = 'accepted')::int`,
      })
      .from(rfqRecipients)
      .where(
        and(
          eq(rfqRecipients.vendorOrgId, vendorOrgId),
          inArray(rfqRecipients.status, ['submitted', 'accepted']),
          gte(rfqRecipients.updatedAt, period.from),
          lt(rfqRecipients.updatedAt, period.to),
        ),
      );
    return row;
  },

  /**
   * How many POs the vendor answered in the period and the mean time it took them to answer.
   *
   * Known undercount: a re-issued PO reuses its row and clears the earlier response, so a
   * rejection the customer answered with a new PO is no longer visible here.
   */
  poResponseStats: async (
    vendorOrgId: string,
    period: Period,
  ): Promise<{ responded: number; avgResponseHours: number | null }> => {
    const [row] = await db.orm
      .select({
        responded: sql<number>`count(*)::int`,
        // null over zero rows, which the service reports as "no data" rather than 0 hours.
        avgResponseHours: sql<
          number | null
        >`avg(extract(epoch from ${poPiAgreements.poRespondedAt} - ${poPiAgreements.poIssuedAt})) / 3600`.mapWith(
          (value: string | null) => (value === null ? null : Number(value)),
        ),
      })
      .from(poPiAgreements)
      .where(
        and(
          eq(poPiAgreements.vendorOrgId, vendorOrgId),
          isNotNull(poPiAgreements.poRespondedAt),
          gte(poPiAgreements.poRespondedAt, period.from),
          lt(poPiAgreements.poRespondedAt, period.to),
        ),
      );
    return row;
  },

  /**
   * Σ of the vendor's orders' installments settled in the period, in minor units. Bucketed by
   * the installment's `updated_at` because it has no paid-at column: settlement is the last
   * write to a `paid` installment, so the two coincide. This is what customers paid the
   * platform on the vendor's orders — there is no payout record yet to report instead.
   */
  sumPaidInstallmentsByCurrency: async (
    sellerOrgId: string,
    period: Period,
  ): Promise<MoneyByCurrency> => {
    const rows = await db.orm
      .select({
        // An installment is denominated in its ORDER's currency — there is no currency column on
        // the installment itself, which is why this groups by the joined order's.
        currency: orders.currency,
        total: sql<number>`coalesce(sum(${orderInstallments.amount}), 0)`.mapWith(Number),
      })
      .from(orderInstallments)
      .innerJoin(orders, eq(orders.id, orderInstallments.orderId))
      .where(
        and(
          eq(orders.sellerOrgId, sellerOrgId),
          eq(orderInstallments.status, 'paid'),
          gte(orderInstallments.updatedAt, period.from),
          lt(orderInstallments.updatedAt, period.to),
        ),
      )
      .groupBy(orders.currency);
    return toMoneyByCurrency(rows);
  },
});

export type VendorOverviewRepository = ReturnType<typeof createVendorOverviewRepository>;
