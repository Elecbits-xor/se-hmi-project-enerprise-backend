import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import {
  orderInstallments,
  orderItems,
  orders,
  sourcingProjects,
  shipmentEvents,
  shipmentItems,
  shipments,
} from '../../db/schema/index.js';
import type { QuotePackagingSnapshot } from '../../db/schema/index.js';
import type {
  ShipmentTransportMode,
  ShipmentType,
} from '../../shared/constants/constants.js';
// The ONE allocator for `number_sequences`. Imported across the plane boundary that
// `orders.util.ts` deliberately refuses to cross for `financialYear`, and for the opposite
// reason: a five-line date helper is cheaper to duplicate than to couple, but a second writer to
// a shared counter table would be a second source of document numbers. `shipments.ts` specifies
// the shipment number comes from here "exactly as an order number is".
import { createNumberingRepository } from '../payments/payment.numbering.repository.js';
// A dispatch is the buyer's advance ship notice, so it writes their expected receipt. Called
// across the feature boundary the way the project-create transactions call `createShares`: this
// file owns the shipment and order tables and does the reading, that one owns the receipt tables
// and does the writing, and both land in the transaction opened here.
import { createDispatchReceipt } from '../inward/inward.dispatch.js';
import { issueStockForShipment, returnStockForShipment } from '../stock/index.js';
import { LIVE_ALLOCATION_FILTER } from './orders.repository.js';
import {
  CLOCK_GRACE_MS,
  isShipmentInTransit,
  canTransition,
  isShipmentEditable,
  SHIPMENT_MANUAL_EVENT_CODES,
  SHIPMENT_TRANSITION_TARGET,
  type ShipmentManualEventCode,
  type ShipmentTransitionAction,
} from './orders.schema.js';
import { financialYear } from '../../shared/helpers/document-series.js';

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
 * **Lock order, everywhere in this file:** `orders` → `shipments` → `shipment_items` →
 * `order_items`, and within one table always by ASCENDING ID. A deadlock needs two transactions
 * taking the same pair in opposite orders, so the only defence is that every path agrees on one
 * sequence. Nothing here takes a child before its parent, and `V9` / `V10`, which touch a single
 * shipment row, take that one lock and no other. Anything added later — the customer's receive,
 * short-closing an order, cancelling an order with its consignments — joins the SAME chain, with
 * inventory at the END of it, because inventory is reachable from flows that start elsewhere.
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
  shippedMpnOrName: string | null;
  manufacturer: string | null;
  dateCode: string | null;
  /** The SELLER's own catalogue code for the part — their SKU, free text. */
  supplierPartNumber: string | null;
  lotNumber: string | null;
  manufacturerLotCode: string | null;
  countryOfOrigin: string | null;
  /** The catalogue form, already resolved and frozen by the service — the boundary takes an id. */
  packaging: QuotePackagingSnapshot | null;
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
  /**
   * How it is packed and how it travels, stated when the consignment is planned (docs/46).
   *
   * `boxCount` and `shipmentType` are left UNDEFINED rather than defaulted here when the caller
   * did not say: the column defaults are 1 and `national`, and repeating them in three places is
   * how two of them come to disagree.
   */
  boxCount?: number;
  totalWeightKg?: string | null;
  shipmentType?: ShipmentType;
  transportMode?: ShipmentTransportMode | null;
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
          boxCount: input.boxCount,
          totalWeightKg: input.totalWeightKg,
          shipmentType: input.shipmentType,
          transportMode: input.transportMode,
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
          shippedMpnOrName: item.shippedMpnOrName,
          manufacturer: item.manufacturer,
          dateCode: item.dateCode,
          supplierPartNumber: item.supplierPartNumber,
          manufacturerLotCode: item.manufacturerLotCode,
          lotNumber: item.lotNumber,
          countryOfOrigin: item.countryOfOrigin,
          packaging: item.packaging,
        })),
      );

      // The timeline's first entry. `occurredAt` is set explicitly rather than defaulted because
      // the column records when the thing HAPPENED — for a vendor action that is now, but the
      // distinction from `createdAt` is the one carrier scans depend on, so it is never implicit.
      // Taken from the DATABASE's clock so it cannot land before the row it describes (`dbNow`).
      await tx.orm.insert(shipmentEvents).values({
        shipmentId: shipment.id,
        code: 'created',
        source: 'vendor',
        description: `Consignment drafted with ${input.items.length} line${
          input.items.length === 1 ? '' : 's'
        }`,
        occurredAt: await dbNow(tx),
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
    boxCount?: number;
    totalWeightKg?: string | null;
    shipmentType?: ShipmentType;
    transportMode?: ShipmentTransportMode | null;
    note?: string | null;
  }): Promise<void> =>
    db.transaction(async (tx) => {
      // ORDER FIRST, then the shipment (see the module header). This method never writes the order
      // row, so on its own it could not deadlock — the lock is taken to keep ONE rule across every
      // write in this file, rather than "the order first, except here".
      await tx.orm
        .select({ id: orders.id })
        .from(orders)
        .where(eq(orders.id, input.orderId))
        .limit(1)
        .for('update');

      const [shipment] = await tx.orm
        .select({ id: shipments.id, status: shipments.status })
        .from(shipments)
        .where(eq(shipments.id, input.shipmentId))
        .limit(1)
        .for('update');

      // Existence and ownership were proved by the service's scoped read; this is the status
      // under the lock, which is the part that can have changed since.
      if (!shipment) throw createError(404, 'Shipment not found');
      if (!isShipmentEditable(shipment.status)) {
        throw createError(
          409,
          `A ${shipment.status} consignment can no longer be edited`,
          { code: 'SHIPMENT_NOT_EDITABLE' },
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
            shippedMpnOrName: item.shippedMpnOrName,
            manufacturer: item.manufacturer,
            dateCode: item.dateCode,
            supplierPartNumber: item.supplierPartNumber,
            manufacturerLotCode: item.manufacturerLotCode,
            lotNumber: item.lotNumber,
            countryOfOrigin: item.countryOfOrigin,
            packaging: item.packaging,
          })),
        );
      }

      // Only the keys the caller actually sent. Spreading the whole input would write `undefined`
      // over columns nobody mentioned, turning "leave it alone" into "clear it".
      const patch: Partial<typeof shipments.$inferInsert> = { updatedAt: new Date() };
      if (input.shipToSnapshot !== undefined) patch.shipToSnapshot = input.shipToSnapshot;
      if (input.shipFromSnapshot !== undefined)
        patch.shipFromSnapshot = input.shipFromSnapshot;
      if (input.boxCount !== undefined) patch.boxCount = input.boxCount;
      if (input.totalWeightKg !== undefined) patch.totalWeightKg = input.totalWeightKg;
      if (input.shipmentType !== undefined) patch.shipmentType = input.shipmentType;
      if (input.transportMode !== undefined) patch.transportMode = input.transportMode;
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
        occurredAt: await dbNow(tx),
        actorMembershipId: input.membershipId,
      });
    }),

  /**
   * Move a consignment along its lifecycle (docs/28 D19, §6).
   *
   * One method for five actions, because they share the whole shape of the work: lock, validate
   * the transition, gate it, patch the row, write the event, and recompute the order's fulfilment.
   * Only the middle two differ per action, and those are the `switch`es below.
   *
   * Two gates are real, and only on `dispatch`:
   *
   *   - a HELD order refuses dispatch but not planning (docs/28 §3.3) — the hold exists so a
   *     programme can be paused without unwinding allocations or the installment schedule;
   *   - the §7.1 COVERAGE gate under `before_dispatch`, which computes its own value rather than
   *     reusing the published `dispatchedQty`. That figure deliberately includes replacements, and
   *     a replacement is not a second sale (D9) — billing it would charge for one unit twice.
   *
   * `E_WAY_BILL_REQUIRED` is deliberately NOT enforced: the threshold it compares against is
   * §12.8 open point #4 and does not exist yet. Inventing one would block real dispatches at a
   * number nobody agreed, so the bill is recorded when sent and never demanded.
   */
  transitionShipment: async (input: {
    shipmentId: string;
    orderId: string;
    membershipId: string;
    action: ShipmentTransitionAction;
    boxCount?: number;
    totalWeightKg?: string | null;
    shipmentType?: ShipmentType;
    transportMode?: ShipmentTransportMode | null;
    carrier?: string;
    trackingNumber?: string;
    trackingUrl?: string | null;
    eWayBill?: { number: string; validUntil: string } | null;
    challanNumber?: string | null;
    vehicleNumber?: string | null;
    challanDate?: string | null;
    occurredAt?: string;
    expectedDeliveryAt?: string | null;
    receivedByName?: string | null;
    reason?: string;
  }): Promise<void> =>
    db.transaction(async (tx) => {
      // ORDER FIRST, then the shipment — the house lock order (see the module header). Every
      // transition ends by rewriting the order's `fulfilment_status`, so this row is locked either
      // way; taking it up front costs nothing and removes the separate lock `dispatch` used to
      // take after the shipment. The columns are the ones the dispatch gates need.
      const [order] = await tx.orm
        .select({
          releaseRule: orders.releaseRule,
          amountPaid: orders.amountPaid,
          heldAt: orders.heldAt,
          holdReason: orders.holdReason,
          // The nearest thing to a PO number, stamped on the receipt a dispatch creates.
          // The buyer's PO for this order, frozen at checkout. It is what the gate matches the
          // delivery against, so the receipt carries it — and nothing else stands in for it.
          poNumber: orders.poNumber,
        })
        .from(orders)
        .where(eq(orders.id, input.orderId))
        .limit(1)
        .for('update');

      const [shipment] = await tx.orm
        .select({
          id: shipments.id,
          status: shipments.status,
          // Stamped onto the receipt a dispatch creates: how many cartons the gate should see.
          boxCount: shipments.boxCount,
          shipmentNumber: shipments.shipmentNumber,
          // Stamped onto the receipt a dispatch creates: the project it belongs to, and the
          // vehicle it travels on.
          projectId: shipments.projectId,
          vehicleNumber: shipments.vehicleNumber,
          // The challan this consignment already carries, so a dispatch that does not name one
          // keeps it rather than wiping it (docs/40).
          challanNumber: shipments.challanNumber,
          challanDate: shipments.challanDate,
          // Read for the chronology checks below: a delivery or a return cannot predate the
          // dispatch it followed, and no milestone can predate the consignment itself.
          dispatchedAt: shipments.dispatchedAt,
          createdAt: shipments.createdAt,
          readyAt: shipments.readyAt,
          // The two parties and the promised date, for the receipt a dispatch creates. Added to
          // this projection rather than read separately: the row is already locked here, so
          // widening the SELECT costs nothing and takes no second lock.
          orgId: shipments.orgId,
          sellerOrgId: shipments.sellerOrgId,
          expectedDeliveryAt: shipments.expectedDeliveryAt,
        })
        .from(shipments)
        .where(eq(shipments.id, input.shipmentId))
        .limit(1)
        .for('update');

      if (!shipment) throw createError(404, 'Shipment not found');
      if (!canTransition(input.action, shipment.status)) {
        throw createError(
          409,
          `A ${shipment.status} consignment cannot accept the '${input.action}' action`,
          {
            code: 'INVALID_SHIPMENT_TRANSITION',
            details: {
              from: shipment.status,
              to: SHIPMENT_TRANSITION_TARGET[input.action],
            },
          },
        );
      }

      // ONE instant for this whole transition, from the DATABASE's clock — the column, the event
      // and `updated_at` all carry it, and the guards below measure against it.
      //
      // It replaces `new Date()`, which read the app host's clock while `created_at` read the
      // database's. Two clocks that disagree produce a timeline nobody can explain: on this
      // deployment a `ready` event has landed 15 seconds before the request that caused it was
      // recorded. A vendor-supplied stamp is still honoured — that is what back-dating a dispatch
      // means — it is only the "now" case that stops guessing whose clock to believe.
      const now = await dbNow(tx);
      const rawAt = input.occurredAt ? new Date(input.occurredAt) : now;

      // These timestamps are the timeline's ORDER and, once stored, what every later milestone is
      // measured against, so both ways of making them nonsense are handled here, under the same
      // lock that reads `dispatched_at`: a future stamp is refused outright, while one that lands
      // just before the dispatch is clamped to it (see `notBeforeDispatch`).
      //
      // A caller that sends nothing gets the database's `now` above, which passes both by
      // construction. A caller that DOES send one is measured against that same clock, so a
      // drifting app host can no longer refuse an honest timestamp as "in the future".
      if (rawAt.getTime() > now.getTime() + CLOCK_GRACE_MS) {
        throw createError(
          400,
          `A ${ACTION_NOUN[input.action]} cannot be recorded in the future`,
          { code: 'TRANSITION_TIME_IN_FUTURE' },
        );
      }
      // …and nothing may predate the consignment itself. Only a CLIENT-supplied stamp can: the
      // server's own `now` is later than the row by construction.
      if (input.occurredAt) notBeforeShipment(rawAt, shipment, ACTION_NOUN[input.action]);

      const at =
        input.action === 'deliver' || input.action === 'return'
          ? notBeforeDispatch(
              rawAt,
              shipment.dispatchedAt,
              `A ${ACTION_NOUN[input.action]} cannot be earlier than the dispatch`,
              'TRANSITION_BEFORE_DISPATCH',
            )
          : rawAt;
      // Typed against the TABLE, not `Record<string, unknown>`. A bare index signature has no
      // properties in common with Drizzle's update source, so it type-checks against nothing —
      // a mistyped column name or a stale enum value would compile and then fail at runtime. This
      // is the one place that writes seven status and timestamp columns across five actions, so it
      // is the last place to give that up. Same shape `payment.order.repository` uses.
      const patch: Partial<typeof shipments.$inferInsert> = { updatedAt: now };

      switch (input.action) {
        case 'ready': {
          /*
           * NO PACKING-LIST GATE ANY MORE. `PACKAGES_REQUIRED` refused a consignment whose
           * packing list said nothing — `{}` and `{"boxes":[]}` both validated and were both
           * truthy — and `box_count NOT NULL DEFAULT 1` leaves no such state to refuse. The
           * guard was deleted rather than left in place where it could no longer fire.
           *
           * The fields are still ACCEPTED here, because marking ready is the last moment a
           * warehouse can correct what it actually packed, and the shipping label is rendered on
           * this transition from exactly these numbers.
           */
          patch.status = 'ready_to_dispatch';
          patch.readyAt = at;
          if (input.boxCount !== undefined) patch.boxCount = input.boxCount;
          if (input.totalWeightKg !== undefined)
            patch.totalWeightKg = input.totalWeightKg;
          if (input.shipmentType !== undefined) patch.shipmentType = input.shipmentType;
          if (input.transportMode !== undefined)
            patch.transportMode = input.transportMode;
          break;
        }

        case 'dispatch': {
          // `order` was read and locked at the top of the transaction.
          if (order?.heldAt) {
            throw createError(
              409,
              `This order is on hold${order.holdReason ? `: ${order.holdReason}` : ''}`,
              { code: 'ORDER_ON_HOLD' },
            );
          }

          if (order?.releaseRule === 'before_dispatch') {
            // Everything already gone, PLUS this consignment — and never a replacement row.
            const [covered] = await tx.orm
              .select({
                value: sql<string>`coalesce(sum(${shipmentItems.quantity} * ${orderItems.unitAmount}), 0)`,
              })
              .from(shipmentItems)
              .innerJoin(shipments, eq(shipments.id, shipmentItems.shipmentId))
              .innerJoin(orderItems, eq(orderItems.id, shipmentItems.orderItemId))
              .where(
                and(
                  eq(shipmentItems.orderId, input.orderId),
                  sql`${shipmentItems.replacementOfShipmentItemId} is null`,
                  sql`(${shipments.status} in ('dispatched', 'delivered', 'received')
                       or ${shipments.id} = ${input.shipmentId})`,
                ),
              );

            const dispatchedValue = Number(covered?.value ?? 0);
            if (order.amountPaid < dispatchedValue) {
              const [next] = await tx.orm
                .select({ id: orderInstallments.id })
                .from(orderInstallments)
                .where(
                  and(
                    eq(orderInstallments.orderId, input.orderId),
                    sql`${orderInstallments.status} not in ('paid', 'cancelled')`,
                  ),
                )
                .orderBy(asc(orderInstallments.sequence))
                .limit(1);

              throw createError(
                409,
                'The paid amount does not cover the value of what would be dispatched',
                {
                  code: 'SHIPMENT_NOT_COVERED',
                  details: {
                    amountPaid: order.amountPaid,
                    dispatchedValue,
                    shortfall: dispatchedValue - order.amountPaid,
                    nextInstallmentId: next?.id ?? null,
                  },
                },
              );
            }
          }

          patch.status = 'dispatched';
          patch.dispatchedAt = at;
          patch.dispatchedByMembershipId = input.membershipId;
          patch.carrier = input.carrier;
          patch.trackingNumber = input.trackingNumber;
          patch.trackingUrl = input.trackingUrl ?? null;
          patch.expectedDeliveryAt = input.expectedDeliveryAt
            ? new Date(input.expectedDeliveryAt)
            : null;
          // The carrier has it; `status` now sits still at `dispatched` while THIS moves on its
          // own through in_transit / out_for_delivery (docs/29 §12.6).
          patch.trackingStatus = 'picked_up';
          if (input.eWayBill) {
            patch.eWayBillNumber = input.eWayBill.number;
            patch.eWayBillGeneratedAt = new Date();
            patch.eWayBillValidUntil = new Date(input.eWayBill.validUntil);
          }
          /*
           * The dispatch's challan where it names one, else whatever the consignment already
           * carries — the same precedence `vehicleNumber` uses on the next line.
           *
           * It was an unconditional overwrite, which was harmless while the dispatch form was
           * the only writer. Now that issuing a challan stamps the number here (docs/40),
           * dispatching without retyping it wiped the number AND wrote that null onto the
           * buyer's receipt, so the gate saw nothing for a challan that had been issued.
           */
          patch.challanNumber = input.challanNumber ?? shipment.challanNumber ?? null;
          patch.challanDate = input.challanDate
            ? new Date(input.challanDate)
            : (shipment.challanDate ?? null);
          patch.vehicleNumber = input.vehicleNumber ?? null;
          break;
        }

        case 'deliver':
          patch.status = 'delivered';
          patch.deliveredAt = at;
          patch.deliveredByMembershipId = input.membershipId;
          patch.trackingStatus = 'delivered';
          break;

        case 'return':
          patch.status = 'returned';
          patch.returnedAt = at;
          patch.returnReason = input.reason;
          patch.trackingStatus = 'returned_to_origin';
          // No `returned_by`: a return is REPORTED, not decided (see the column comments).
          break;

        case 'cancel':
          patch.status = 'cancelled';
          patch.cancelledAt = at;
          patch.cancelledByMembershipId = input.membershipId;
          patch.cancelReason = input.reason;
          break;
      }

      await tx.orm.update(shipments).set(patch).where(eq(shipments.id, input.shipmentId));

      await tx.orm.insert(shipmentEvents).values({
        shipmentId: input.shipmentId,
        code: TRANSITION_PAST[input.action],
        source: 'vendor',
        description: describeTransition(input),
        occurredAt: at,
        actorMembershipId: input.membershipId,
      });

      // The buyer's expected receipt, in this same transaction — the vendor dispatching IS the
      // advance ship notice, and until now it went nowhere: the customer typed the whole delivery
      // in again when the truck arrived. Dispatch is the right moment because it is the first
      // irreversible one; a `ready_to_dispatch` consignment can still be edited or cancelled, and
      // the receipt would have to be deleted again.
      //
      // Reading stays here (these are the orders tables) and writing happens there (those are the
      // receipt tables). It cannot fail the dispatch — see `createDispatchReceipt`.
      if (input.action === 'dispatch') {
        const dispatched = await tx.orm
          .select({
            shipmentItemId: shipmentItems.id,
            orderItemId: shipmentItems.orderItemId,
            quantity: shipmentItems.quantity,
            shippedMpnOrName: shipmentItems.shippedMpnOrName,
            manufacturer: shipmentItems.manufacturer,
            // The label, carried across to the receipt so the gate sees what the vendor declared
            // rather than an empty column with a join available.
            lotNumber: shipmentItems.lotNumber,
            manufacturerLotCode: shipmentItems.manufacturerLotCode,
            dateCode: shipmentItems.dateCode,
            name: orderItems.name,
            serviceType: orderItems.serviceType,
            // What the line was bought as, for matching it to the vendor's own stock.
            metadata: orderItems.metadata,
          })
          .from(shipmentItems)
          .innerJoin(orderItems, eq(orderItems.id, shipmentItems.orderItemId))
          .where(eq(shipmentItems.shipmentId, input.shipmentId))
          .orderBy(asc(shipmentItems.createdAt), asc(shipmentItems.id));

        /*
         * The vendor's shelf empties as the goods leave: the stocked parts in this consignment
         * come out of inventory, and the project's reservation is used first. In this same
         * transaction, and BEFORE the receipt, because it can refuse: a consignment the vendor
         * does not have the stock for is not dispatched at all (SHIPMENT_STOCK_SHORT).
         */
        await issueStockForShipment(tx, {
          vendorOrgId: shipment.sellerOrgId,
          projectId: shipment.projectId,
          shipmentId: input.shipmentId,
          shipmentNumber: shipment.shipmentNumber,
          membershipId: input.membershipId,
          lines: dispatched,
        });

        /*
         * The project's BOM kind, for the receipt's MPN rule. One row, not a join on the line
         * select above: a consignment ships one project, so every line shares it.
         *
         * Null for fab, assembly and box build — they have no `sourcing_projects` row at all,
         * which is exactly the answer the rule wants from them.
         */
        const [sourcing] = await tx.orm
          .select({ bomType: sourcingProjects.bomType })
          .from(sourcingProjects)
          .where(eq(sourcingProjects.id, shipment.projectId))
          .limit(1);

        await createDispatchReceipt(tx, {
          orgId: shipment.orgId,
          vendorOrgId: shipment.sellerOrgId,
          bomType: sourcing?.bomType ?? null,
          shipmentId: input.shipmentId,
          shipmentNumber: shipment.shipmentNumber,
          orderId: input.orderId,
          projectId: shipment.projectId,
          poNumber: order?.poNumber ?? null,
          challanNumber: patch.challanNumber ?? null,
          challanDate: patch.challanDate ?? null,
          // Whatever this dispatch just recorded, else whatever the consignment already carried —
          // the same precedence the expected-delivery date uses below.
          vehicleNumber: patch.vehicleNumber ?? shipment.vehicleNumber ?? null,
          // The date just promised, falling back to whatever the consignment already carried.
          expectedDeliveryAt: patch.expectedDeliveryAt ?? shipment.expectedDeliveryAt,
          // A real column now, so there is nothing left to interpret: see `cartonCountOf`'s
          // removal in docs/46 phase 0.
          expectedCartonCount: patch.boxCount ?? shipment.boxCount,
          lines: dispatched,
        });
      }

      // A consignment that comes back puts every piece back where its dispatch took it from.
      if (input.action === 'return') {
        await returnStockForShipment(tx, {
          vendorOrgId: shipment.sellerOrgId,
          shipmentId: input.shipmentId,
          shipmentNumber: shipment.shipmentNumber,
          membershipId: input.membershipId,
        });
      }

      await recomputeFulfilment(tx, input.orderId);
    }),

  /**
   * Record a tracking milestone by hand, and move `trackingStatus` if it is the newest (docs/29
   * V10).
   *
   * **Newest by `occurred_at`, not by insert.** Scans are entered late and out of order, so a
   * vendor recording Monday's "in transit" after Tuesday's "out for delivery" must not move the
   * status back. The comparison is against every event that has SET the tracking status — the
   * `dispatched` event (which set `picked_up`) and earlier manual milestones — and a tie goes to
   * the new entry, the one a person just confirmed. A `note` never moves it.
   *
   * The lifecycle does not change, so `fulfilment_status` is not recomputed: that is derived from
   * `status` alone (D20).
   *
   * `last_tracked_at` is left alone — it records when a CARRIER feed was applied, and this is not
   * one.
   */
  addShipmentEvent: async (input: {
    shipmentId: string;
    membershipId: string;
    code: ShipmentManualEventCode;
    description: string;
    location: string | null;
    occurredAt: Date;
  }): Promise<void> =>
    db.transaction(async (tx) => {
      // Locked so a concurrent `deliver` or `return` cannot land between the status check and the
      // tracking update, leaving a delivered consignment showing "out for delivery".
      const [shipment] = await tx.orm
        .select({ status: shipments.status, dispatchedAt: shipments.dispatchedAt })
        .from(shipments)
        .where(eq(shipments.id, input.shipmentId))
        .limit(1)
        .for('update');

      if (!shipment) throw createError(404, 'Shipment not found');
      if (!isShipmentInTransit(shipment.status)) {
        throw createError(
          409,
          `A ${shipment.status} consignment takes no tracking events — only a dispatched one does`,
          { code: 'SHIPMENT_NOT_IN_TRANSIT' },
        );
      }
      // Re-checked here against the locked row: the service's copy was read without a lock.
      const occurredAt = notBeforeDispatch(
        input.occurredAt,
        shipment.dispatchedAt,
        'A tracking event cannot be earlier than the dispatch',
        'EVENT_BEFORE_DISPATCH',
      );

      if (input.code !== 'note') {
        // The dispatch (which set `picked_up`) and every manual milestone set the tracking
        // status; a `note` is commentary, not a position, so it neither sets it nor counts here.
        const trackingCodes = [
          TRANSITION_PAST.dispatch,
          ...SHIPMENT_MANUAL_EVENT_CODES.filter((code) => code !== 'note'),
        ];

        // The newest such event. Selected as a row rather than `max()` so the driver maps the
        // column to a real Date, and the (shipment_id, occurred_at) index serves the ordering.
        const [latest] = await tx.orm
          .select({ occurredAt: shipmentEvents.occurredAt })
          .from(shipmentEvents)
          .where(
            and(
              eq(shipmentEvents.shipmentId, input.shipmentId),
              inArray(shipmentEvents.code, trackingCodes),
            ),
          )
          .orderBy(desc(shipmentEvents.occurredAt))
          .limit(1);

        if (!latest || occurredAt >= latest.occurredAt) {
          await tx.orm
            .update(shipments)
            .set({ trackingStatus: input.code, updatedAt: new Date() })
            .where(eq(shipments.id, input.shipmentId));
        }
      }

      await tx.orm.insert(shipmentEvents).values({
        shipmentId: input.shipmentId,
        code: input.code,
        source: 'vendor',
        description: input.description,
        location: input.location,
        occurredAt,
        actorMembershipId: input.membershipId,
      });
    }),

  /**
   * Correct the carrier details of a dispatched consignment, and record what changed (docs/29 V9).
   *
   * `undefined` means "not mentioned" and `null` means "clear", as in `updateShipment`. Only fields
   * whose value actually DIFFERS are written, and the `tracking_updated` event lists each one as
   * old → new — the customer is told about a correction rather than finding a different AWB with
   * no explanation. When nothing differs, nothing is written at all.
   *
   * `tracking_status` is untouched: a corrected AWB does not mean the parcel moved. Milestones
   * move it (V10).
   */
  updateShipmentTracking: async (input: {
    shipmentId: string;
    membershipId: string;
    carrier?: string;
    trackingNumber?: string;
    vehicleNumber?: string | null;
    trackingUrl?: string | null;
    eWayBill?: { number: string; validUntil: string } | null;
    expectedDeliveryAt?: string | null;
  }): Promise<void> =>
    db.transaction(async (tx) => {
      // Locked so the comparison below is against the values actually being replaced, and so a
      // concurrent `deliver` cannot slip in between the status check and the write.
      const [shipment] = await tx.orm
        .select({
          status: shipments.status,
          carrier: shipments.carrier,
          trackingNumber: shipments.trackingNumber,
          vehicleNumber: shipments.vehicleNumber,
          trackingUrl: shipments.trackingUrl,
          eWayBillNumber: shipments.eWayBillNumber,
          eWayBillValidUntil: shipments.eWayBillValidUntil,
          expectedDeliveryAt: shipments.expectedDeliveryAt,
        })
        .from(shipments)
        .where(eq(shipments.id, input.shipmentId))
        .limit(1)
        .for('update');

      if (!shipment) throw createError(404, 'Shipment not found');
      if (!isShipmentInTransit(shipment.status)) {
        throw createError(
          409,
          `A ${shipment.status} consignment's carrier details can no longer be corrected — only a dispatched one's can`,
          { code: 'SHIPMENT_NOT_IN_TRANSIT' },
        );
      }

      const patch: Partial<typeof shipments.$inferInsert> = {};
      // One "label old → new" line per field that actually differs; joined into the event text.
      const changes: string[] = [];
      const recordChange = (
        label: string,
        from: string | null,
        to: string | null,
      ): void => {
        changes.push(`${label} ${from ?? '(none)'} → ${to ?? '(none)'}`);
      };

      if (input.carrier !== undefined && input.carrier !== shipment.carrier) {
        recordChange('carrier', shipment.carrier, input.carrier);
        patch.carrier = input.carrier;
      }
      if (
        input.trackingNumber !== undefined &&
        input.trackingNumber !== shipment.trackingNumber
      ) {
        recordChange('AWB', shipment.trackingNumber, input.trackingNumber);
        patch.trackingNumber = input.trackingNumber;
      }
      if (
        input.vehicleNumber !== undefined &&
        (input.vehicleNumber ?? null) !== shipment.vehicleNumber
      ) {
        recordChange('vehicle', shipment.vehicleNumber, input.vehicleNumber ?? null);
        patch.vehicleNumber = input.vehicleNumber ?? null;
      }
      if (input.trackingUrl !== undefined && input.trackingUrl !== shipment.trackingUrl) {
        recordChange('tracking link', shipment.trackingUrl, input.trackingUrl);
        patch.trackingUrl = input.trackingUrl;
      }

      if (input.expectedDeliveryAt !== undefined) {
        const next = input.expectedDeliveryAt ? new Date(input.expectedDeliveryAt) : null;
        if (!sameInstant(next, shipment.expectedDeliveryAt)) {
          recordChange(
            'ETA',
            formatInstant(shipment.expectedDeliveryAt),
            formatInstant(next),
          );
          patch.expectedDeliveryAt = next;
        }
      }

      if (input.eWayBill !== undefined) {
        // The pair travels as a unit: a bill is a number AND its validity, or it is `null`.
        const nextNumber = input.eWayBill?.number ?? null;
        const nextValidUntil = input.eWayBill
          ? new Date(input.eWayBill.validUntil)
          : null;
        if (nextNumber !== shipment.eWayBillNumber) {
          recordChange('e-way bill', shipment.eWayBillNumber, nextNumber);
          patch.eWayBillNumber = nextNumber;
          // A different bill was generated, or the bill was removed: the timestamp follows it.
          patch.eWayBillGeneratedAt = nextNumber ? new Date() : null;
        }
        if (!sameInstant(nextValidUntil, shipment.eWayBillValidUntil)) {
          recordChange(
            'e-way bill valid until',
            formatInstant(shipment.eWayBillValidUntil),
            formatInstant(nextValidUntil),
          );
          patch.eWayBillValidUntil = nextValidUntil;
        }
      }

      if (changes.length === 0) return;

      await tx.orm
        .update(shipments)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(shipments.id, input.shipmentId));

      await tx.orm.insert(shipmentEvents).values({
        shipmentId: input.shipmentId,
        code: 'tracking_updated',
        source: 'vendor',
        description: `Carrier details corrected — ${changes.join('; ')}`,
        occurredAt: await dbNow(tx),
        actorMembershipId: input.membershipId,
      });
    }),
});

const sameInstant = (a: Date | null, b: Date | null): boolean =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null);

/** Minute precision in UTC — what a person reads on a timeline, without pretending to a timezone
 *  the server does not know. */
const formatInstant = (d: Date | null): string | null =>
  d ? `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC` : null;

/**
 * A time that must not precede the dispatch — clamped when it is only just early, refused when it
 * is genuinely wrong.
 *
 * Inside `CLOCK_GRACE_MS` the vendor meant "now" and their clock or their minutes-only picker put
 * it a little behind the dispatch we stored; returning the dispatch time records what they meant
 * and keeps the timeline in order. Beyond that the value is a different day or a different job, so
 * it is refused with the caller's own code and both times to compare.
 */
/**
 * The DATABASE's clock, read once per transaction and used for everything that happened "now".
 *
 * `created_at` defaults to `now()`, so it has always been the database's. Every `occurred_at`
 * this file stamps used to be `new Date()` — the APP HOST's. When the two hosts disagree, and on
 * this deployment they have disagreed by as much as 15 seconds, the timeline reads as nonsense:
 * a consignment whose `created` event happened 15 seconds before the consignment row existed.
 *
 * Reading it once also makes a transaction internally consistent — the column, the event and
 * `updated_at` all carry the same instant instead of three successive readings.
 *
 * `tx.query` rather than the builder: `select now()` has no table to build against, and this is a
 * clock reading rather than a query over data.
 */
const dbNow = async (tx: DbClient): Promise<Date> => {
  const [row] = await tx.query<{ now: Date }>('select now() as now');
  return row.now;
};

/**
 * Refuse a milestone the consignment's own history contradicts: one stamped before the
 * consignment existed, or before it was packed.
 *
 * The two guards beside this one leave a hole between them. "Not in the future" passes anything
 * in the past, and `notBeforeDispatch` only constrains what follows a dispatch — nothing
 * constrains the DISPATCH. So a vendor could record a consignment as having left at 11:59 while
 * the row itself was created at 17:28 and packed at 17:29: shipped five hours before it was
 * drafted, accepted without a word.
 *
 * That is not cosmetic. `dispatched_at` is the floor every later milestone is measured against,
 * so a dispatch stamped too early silently widens the window in which a bogus delivery time is
 * accepted as valid.
 *
 * REFUSED rather than clamped, unlike a stamp that lands a few seconds before the dispatch. That
 * one is a clock rounding artefact worth absorbing; this is a claim about the past that the
 * record itself contradicts, and quietly moving it would hide a vendor's mistake — or a
 * back-dating they meant to get away with — behind a timestamp we invented.
 */
const notBeforeShipment = (
  at: Date,
  shipment: { createdAt: Date; readyAt: Date | null },
  noun: string,
): void => {
  // `ready_at` where it exists, since a consignment cannot leave before it was packed; the
  // creation instant otherwise, which is the earliest anything about it can be true.
  const floor = shipment.readyAt ?? shipment.createdAt;
  if (at >= floor) return;
  throw createError(
    400,
    `A ${noun} cannot be earlier than the consignment itself (${floor.toISOString()})`,
    {
      code: 'TRANSITION_BEFORE_SHIPMENT',
      details: {
        given: at.toISOString(),
        shipmentCreatedAt: shipment.createdAt.toISOString(),
        readyAt: shipment.readyAt?.toISOString() ?? null,
      },
    },
  );
};

const notBeforeDispatch = (
  at: Date,
  dispatchedAt: Date | null,
  message: string,
  code: string,
): Date => {
  if (!dispatchedAt || at >= dispatchedAt) return at;
  if (dispatchedAt.getTime() - at.getTime() <= CLOCK_GRACE_MS) return dispatchedAt;
  throw createError(400, message, {
    code,
    details: { dispatchedAt: dispatchedAt.toISOString(), given: at.toISOString() },
  });
};

/** What each action is called in a sentence — "a delivery cannot be…", not "a deliver cannot be…". */
const ACTION_NOUN: Record<ShipmentTransitionAction, string> = {
  ready: 'packing',
  dispatch: 'dispatch',
  deliver: 'delivery',
  return: 'return',
  cancel: 'cancellation',
};

/** The event code and past participle for each action — one map, so the timeline's vocabulary and
 *  the error messages cannot drift apart. */
const TRANSITION_PAST = {
  ready: 'ready',
  dispatch: 'dispatched',
  deliver: 'delivered',
  return: 'returned',
  cancel: 'cancelled',
} as const;

const describeTransition = (input: {
  action: ShipmentTransitionAction;
  carrier?: string;
  trackingNumber?: string;
  receivedByName?: string | null;
  reason?: string;
}): string => {
  switch (input.action) {
    case 'ready':
      return 'Packed and ready to dispatch';
    case 'dispatch':
      return `Dispatched via ${input.carrier} (${input.trackingNumber})`;
    case 'deliver':
      // The only home this name has — there is no column for it, and losing it would lose the
      // one record of who physically took the goods at the far end.
      return input.receivedByName
        ? `Delivered — received by ${input.receivedByName}`
        : 'Delivered';
    case 'return':
      return `Returned to origin — ${input.reason}`;
    case 'cancel':
      return `Cancelled — ${input.reason}`;
  }
};

/**
 * Recompute `orders.fulfilment_status` from the order's shipments (docs/28 D20).
 *
 * DERIVED, never set: the alternative was a vendor action marking an order fulfilled, which adds a
 * second source of truth that can disagree with the quantities — and then C2 renders
 * `remainingQty: 200` beside `fulfilmentStatus: received`, the exact contradiction splitting the
 * status enum was meant to end.
 *
 * **`>=`, not `=`.** Once replacements exist, dispatched quantity can legitimately exceed the
 * ordered total (D9), and an equality test would strand such an order one rung below forever.
 *
 * The `total > 0` guards matter for the opposite edge: an order whose quantity has all been
 * short-closed has a total of zero, and `0 >= 0` would otherwise report it as fully received.
 */
const recomputeFulfilment = async (tx: DbClient, orderId: string): Promise<void> => {
  const [ordered] = await tx.orm
    .select({
      total: sql<number>`coalesce(sum(${orderItems.quantity} - ${orderItems.cancelledQuantity}), 0)::int`,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId));

  // Same predicates the read publishes, so the order's axis and the per-line numbers agree.
  const [moved] = await tx.orm
    .select({
      dispatched: sql<number>`coalesce(sum(${shipmentItems.quantity}) filter (
        where ${shipments.status} in ('dispatched', 'delivered', 'received')), 0)::int`,
      delivered: sql<number>`coalesce(sum(${shipmentItems.quantity}) filter (
        where ${shipments.status} in ('delivered', 'received')), 0)::int`,
      received: sql<number>`coalesce(sum(${shipmentItems.quantity}) filter (
        where ${shipments.status} = 'received'), 0)::int`,
    })
    .from(shipmentItems)
    .innerJoin(shipments, eq(shipments.id, shipmentItems.shipmentId))
    .where(eq(shipmentItems.orderId, orderId));

  const total = ordered?.total ?? 0;
  const { dispatched = 0, delivered = 0, received = 0 } = moved ?? {};

  const fulfilmentStatus =
    total > 0 && received >= total
      ? 'received'
      : received > 0
        ? 'partially_received'
        : total > 0 && delivered >= total
          ? 'delivered'
          : delivered > 0
            ? 'partially_delivered'
            : total > 0 && dispatched >= total
              ? 'dispatched'
              : dispatched > 0
                ? 'partially_dispatched'
                : 'unfulfilled';

  await tx.orm
    .update(orders)
    .set({ fulfilmentStatus, updatedAt: new Date() })
    .where(eq(orders.id, orderId));
};

export type OrdersShipmentRepository = ReturnType<typeof createOrdersShipmentRepository>;
