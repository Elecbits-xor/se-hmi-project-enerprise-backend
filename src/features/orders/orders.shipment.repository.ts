import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import {
  orderItems,
  orders,
  shipmentEvents,
  shipmentItems,
  shipments,
} from '../../db/schema/index.js';
// The ONE allocator for `number_sequences`. Imported across the plane boundary that
// `orders.util.ts` deliberately refuses to cross for `financialYear`, and for the opposite
// reason: a five-line date helper is cheaper to duplicate than to couple, but a second writer to
// a shared counter table would be a second source of document numbers. `shipments.ts` specifies
// the shipment number comes from here "exactly as an order number is".
import { createNumberingRepository } from '../payments/payment.numbering.repository.js';
import { LIVE_ALLOCATION_FILTER } from './orders.repository.js';
import { financialYear } from './orders.util.js';

/**
 * The dispatch WRITES (docs/29 V3, and V6 / the transition endpoint as they land).
 *
 * A sibling of `orders.repository.ts` rather than a method on it: that file's header scopes it to
 * reads and names the checkout write as living elsewhere, and the split mirrors how `payments/`
 * separates `payment.order` / `payment.settlement` / `payment.numbering`.
 *
 * The transaction lives HERE, not in the service — the house rule stated in
 * `payment.order.repository.ts`. The service computes a fully-formed draft; this turns it into
 * rows, and owns the locking that makes the §5.7 invariant hold under concurrency.
 *
 * **There is no `audit_log` row**, because there is no such table: it was created in migration
 * 0000 and dropped in 0002. What this codebase means by "audited" is a per-domain append-only
 * event table written in the same transaction as the change, plus an actor stamp on the row —
 * `inventory_item_events` is the reference, and `shipment_events` is this domain's equivalent.
 */

/** One allocation to write. The traceability fields describe the reel, and are null off the
 *  component-sourcing path (docs/28 §5.8). */
export type NewShipmentItem = {
  orderItemId: string;
  quantity: number;
  shippedMpn: string | null;
  manufacturer: string | null;
  dateCode: string | null;
  lotNumber: string | null;
  countryOfOrigin: string | null;
  packaging: string | null;
};

/**
 * Everything needed to write one draft consignment. The caller supplies the order's denormalized
 * columns because it has already read and scoped the order — re-reading them here would be a
 * second, unscoped lookup of a row whose ownership was just proved.
 *
 * `shipmentNumber`, `status` and `trackingStatus` are absent on purpose: the number is allocated
 * below, and the two statuses are column defaults. A caller cannot create an already-dispatched
 * consignment.
 */
export type NewShipment = {
  orderId: string;
  projectId: string;
  orgId: string;
  sellerOrgId: string;
  membershipId: string;
  shipToSnapshot: Record<string, unknown>;
  shipFromSnapshot: Record<string, unknown> | null;
  note: string | null;
  items: NewShipmentItem[];
};

export const createOrdersShipmentRepository = (db: DbClient) => ({
  /**
   * Create a draft consignment and allocate its quantity, in one transaction (docs/29 V3).
   *
   * The whole point of this method is the ORDER of its first three steps, which is what makes
   * docs/28 §5.7 hold when two vendor members plan consignments at the same moment:
   *
   *   1. lock the ORDER row, and re-check it is still `open`;
   *   2. lock the affected `order_items` rows, **by ascending id**;
   *   3. only then sum what is already allocated, and compare.
   *
   * Locking before summing is the requirement §5.7 states outright — the invariant spans rows, so
   * it cannot be a CHECK, and a read-then-write without the lock lets two transactions both see
   * the same units as free. Ascending id matters for a subtler reason: two creates whose line sets
   * overlap would deadlock if each locked them in its own order, so the order is fixed rather than
   * incidental. Parent-before-child keeps that consistent with anything else that touches both.
   *
   * Re-checking the order status under the lock duplicates the service's check on purpose, the way
   * `auth.repository.provisionSignup` re-checks the org slug: the service answers the caller
   * quickly and in context, this closes the race between that answer and the insert.
   *
   * A rollback releases the shipment number with everything else, so the series stays gap-free.
   */
  createShipment: async (
    input: NewShipment,
  ): Promise<{ id: string; shipmentNumber: string }> =>
    db.transaction(async (tx) => {
      const lineIds = input.items.map((item) => item.orderItemId);

      const [order] = await tx.orm
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, input.orderId))
        .limit(1)
        .for('update');
      // Already proved to exist and to belong to this seller by the service's scoped read.
      if (order?.status !== 'open') {
        throw createError(
          409,
          `An order that is ${order?.status} takes no new consignment`,
          {
            code: 'ORDER_NOT_OPEN',
          },
        );
      }

      const lines = await tx.orm
        .select({
          id: orderItems.id,
          quantity: orderItems.quantity,
          cancelledQuantity: orderItems.cancelledQuantity,
        })
        .from(orderItems)
        .where(
          and(eq(orderItems.orderId, input.orderId), inArray(orderItems.id, lineIds)),
        )
        .orderBy(asc(orderItems.id))
        .for('update');

      // Scoped to this order, so a line id from someone else's order simply does not come back.
      if (lines.length !== lineIds.length) {
        throw createError(404, 'An order line in items is not on this order', {
          code: 'ORDER_ITEM_NOT_FOUND',
        });
      }

      // The §5.7 sum, using the SAME predicate the read publishes as `remainingQty`.
      const allocations = await tx.orm
        .select({
          orderItemId: shipmentItems.orderItemId,
          allocatedQty: sql<number>`coalesce(sum(${shipmentItems.quantity}) filter (
            where ${LIVE_ALLOCATION_FILTER}), 0)::int`,
        })
        .from(shipmentItems)
        .innerJoin(shipments, eq(shipments.id, shipmentItems.shipmentId))
        .where(
          and(
            eq(shipmentItems.orderId, input.orderId),
            inArray(shipmentItems.orderItemId, lineIds),
          ),
        )
        .groupBy(shipmentItems.orderItemId);

      const allocatedBy = new Map(
        allocations.map((row) => [row.orderItemId, row.allocatedQty]),
      );
      const lineBy = new Map(lines.map((row) => [row.id, row]));

      // Every offending line, not just the first: a vendor packing twenty MPNs should be told
      // about all of them at once rather than discovering them one request at a time.
      const over = input.items.flatMap((item) => {
        const line = lineBy.get(item.orderItemId);
        if (!line) return [];
        const remaining =
          line.quantity -
          line.cancelledQuantity -
          (allocatedBy.get(item.orderItemId) ?? 0);
        return item.quantity > remaining
          ? [{ orderItemId: item.orderItemId, requested: item.quantity, remaining }]
          : [];
      });
      if (over.length > 0) {
        throw createError(
          409,
          `Allocation exceeds what is left to ship on ${over.length} line${
            over.length === 1 ? '' : 's'
          }`,
          { code: 'SHIPMENT_OVER_ALLOCATED', details: { lines: over } },
        );
      }

      const series = financialYear(new Date());
      const { number: shipmentNumber } = await createNumberingRepository(tx).allocate({
        kind: 'shipment',
        series,
        prefix: `SHP/${series}/`,
      });

      const [shipment] = await tx.orm
        .insert(shipments)
        .values({
          orderId: input.orderId,
          projectId: input.projectId,
          orgId: input.orgId,
          sellerOrgId: input.sellerOrgId,
          shipmentNumber,
          shipToSnapshot: input.shipToSnapshot,
          shipFromSnapshot: input.shipFromSnapshot,
          note: input.note,
          createdByMembershipId: input.membershipId,
        })
        .returning({ id: shipments.id, shipmentNumber: shipments.shipmentNumber });

      await tx.orm.insert(shipmentItems).values(
        input.items.map((item) => ({
          shipmentId: shipment.id,
          orderId: input.orderId,
          orderItemId: item.orderItemId,
          quantity: item.quantity,
          shippedMpn: item.shippedMpn,
          manufacturer: item.manufacturer,
          dateCode: item.dateCode,
          lotNumber: item.lotNumber,
          countryOfOrigin: item.countryOfOrigin,
          packaging: item.packaging,
        })),
      );

      // The timeline's first entry. `occurredAt` is set explicitly rather than defaulted because
      // the column records when the thing HAPPENED — for a vendor action that is now, but the
      // distinction from `recordedAt` is the one carrier scans depend on, so it is never implicit.
      await tx.orm.insert(shipmentEvents).values({
        shipmentId: shipment.id,
        code: 'created',
        source: 'vendor',
        description: `Consignment drafted with ${input.items.length} line${
          input.items.length === 1 ? '' : 's'
        }`,
        occurredAt: new Date(),
        actorMembershipId: input.membershipId,
      });

      return shipment;
    }),

  /**
   * Edit a consignment that has not left yet (docs/29 V6).
   *
   * **The self-exclusion is the whole difficulty.** When `items` is replaced, this consignment's
   * OWN rows are already part of the live allocation, so the ceiling has to be re-derived with
   * them left out — otherwise re-sending the same quantity would be read as asking for it twice
   * and a no-op edit would be refused. That is one extra clause on the shared predicate rather
   * than a second predicate: `LIVE_ALLOCATION_FILTER` still decides what "live" means, and this
   * only says "but not me".
   *
   * Lock order differs from `createShipment` on purpose and safely. That one takes the ORDER row
   * first; this takes the SHIPMENT row first, because the shipment's status is what it gates on.
   * Neither then waits on the other's first lock, so there is no cycle — and both queue on
   * `order_items` in ascending id, which is what keeps the ceiling honest when a create and an
   * edit race for the same line.
   */
  updateShipment: async (input: {
    shipmentId: string;
    orderId: string;
    membershipId: string;
    items?: NewShipmentItem[];
    shipToSnapshot?: Record<string, unknown>;
    shipFromSnapshot?: Record<string, unknown> | null;
    packages?: unknown;
    note?: string | null;
  }): Promise<void> =>
    db.transaction(async (tx) => {
      const [shipment] = await tx.orm
        .select({ id: shipments.id, status: shipments.status })
        .from(shipments)
        .where(eq(shipments.id, input.shipmentId))
        .limit(1)
        .for('update');

      // Existence and ownership were proved by the service's scoped read; this is the status
      // under the lock, which is the part that can have changed since.
      if (!shipment) throw createError(404, 'Shipment not found');
      if (shipment.status !== 'draft' && shipment.status !== 'ready_to_dispatch') {
        throw createError(
          409,
          `A ${shipment.status} consignment can no longer be edited`,
          {
            code: 'SHIPMENT_NOT_EDITABLE',
          },
        );
      }

      if (input.items) {
        const lineIds = input.items.map((item) => item.orderItemId);

        const lines = await tx.orm
          .select({
            id: orderItems.id,
            quantity: orderItems.quantity,
            cancelledQuantity: orderItems.cancelledQuantity,
          })
          .from(orderItems)
          .where(
            and(eq(orderItems.orderId, input.orderId), inArray(orderItems.id, lineIds)),
          )
          .orderBy(asc(orderItems.id))
          .for('update');

        if (lines.length !== lineIds.length) {
          throw createError(404, 'An order line in items is not on this order', {
            code: 'ORDER_ITEM_NOT_FOUND',
          });
        }

        const allocations = await tx.orm
          .select({
            orderItemId: shipmentItems.orderItemId,
            allocatedQty: sql<number>`coalesce(sum(${shipmentItems.quantity}) filter (
              where ${LIVE_ALLOCATION_FILTER}
                and ${shipmentItems.shipmentId} <> ${input.shipmentId}), 0)::int`,
          })
          .from(shipmentItems)
          .innerJoin(shipments, eq(shipments.id, shipmentItems.shipmentId))
          .where(
            and(
              eq(shipmentItems.orderId, input.orderId),
              inArray(shipmentItems.orderItemId, lineIds),
            ),
          )
          .groupBy(shipmentItems.orderItemId);

        const allocatedBy = new Map(
          allocations.map((row) => [row.orderItemId, row.allocatedQty]),
        );
        const lineBy = new Map(lines.map((row) => [row.id, row]));

        const over = input.items.flatMap((item) => {
          const line = lineBy.get(item.orderItemId);
          if (!line) return [];
          const remaining =
            line.quantity -
            line.cancelledQuantity -
            (allocatedBy.get(item.orderItemId) ?? 0);
          return item.quantity > remaining
            ? [{ orderItemId: item.orderItemId, requested: item.quantity, remaining }]
            : [];
        });
        if (over.length > 0) {
          throw createError(
            409,
            `Allocation exceeds what is left to ship on ${over.length} line${
              over.length === 1 ? '' : 's'
            }`,
            { code: 'SHIPMENT_OVER_ALLOCATED', details: { lines: over } },
          );
        }

        // Replace wholesale. Safe on a consignment that has not shipped: nothing can be pointing
        // at these rows as a replacement target, because that pointer is only ever set against a
        // REJECTED line, and rejection happens at inspection — three states further on.
        await tx.orm
          .delete(shipmentItems)
          .where(eq(shipmentItems.shipmentId, input.shipmentId));
        await tx.orm.insert(shipmentItems).values(
          input.items.map((item) => ({
            shipmentId: input.shipmentId,
            orderId: input.orderId,
            orderItemId: item.orderItemId,
            quantity: item.quantity,
            shippedMpn: item.shippedMpn,
            manufacturer: item.manufacturer,
            dateCode: item.dateCode,
            lotNumber: item.lotNumber,
            countryOfOrigin: item.countryOfOrigin,
            packaging: item.packaging,
          })),
        );
      }

      // Only the keys the caller actually sent. Spreading the whole input would write `undefined`
      // over columns nobody mentioned, turning "leave it alone" into "clear it".
      const patch: Record<string, unknown> = { updatedAt: new Date() };
      if (input.shipToSnapshot !== undefined) patch.shipToSnapshot = input.shipToSnapshot;
      if (input.shipFromSnapshot !== undefined)
        patch.shipFromSnapshot = input.shipFromSnapshot;
      if (input.packages !== undefined) patch.packages = input.packages;
      if (input.note !== undefined) patch.note = input.note;

      await tx.orm.update(shipments).set(patch).where(eq(shipments.id, input.shipmentId));

      await tx.orm.insert(shipmentEvents).values({
        shipmentId: input.shipmentId,
        code: 'updated',
        source: 'vendor',
        description: input.items
          ? `Consignment updated — ${input.items.length} line${
              input.items.length === 1 ? '' : 's'
            } allocated`
          : 'Consignment details updated',
        occurredAt: new Date(),
        actorMembershipId: input.membershipId,
      });
    }),
});

export type OrdersShipmentRepository = ReturnType<typeof createOrdersShipmentRepository>;
