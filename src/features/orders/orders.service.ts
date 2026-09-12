import createError from 'http-errors';
import {
  remainingQtyOf,
  toOrderFulfilmentDetail,
  toOrderSummary,
  toShipmentDetail,
} from './orders.dto.js';
import type {
  OrderDetailHeaderRow,
  OrderLineFulfilmentRow,
  OrderScope,
  OrdersRepository,
} from './orders.repository.js';
import type {
  ListOrdersQuery,
  OrderFulfilmentDetail,
  OrderList,
  ShipmentDetail,
} from './orders.schema.js';

/**
 * Business logic for the customer's order reads (docs/29 C1).
 *
 * Thin by design: listing orders has no rule beyond "only your own", and that is expressed as
 * the org scope handed to the repository rather than as a check here. The service exists so the
 * controller never talks to a repository directly, and so the vendor side can reuse the same
 * mapping when V1 lands.
 */
export const createOrdersService = (deps: { repo: OrdersRepository }) => {
  const { repo } = deps;

  /**
   * A page of the caller's orders, newest first.
   *
   * `buyerOrgId` is resolved from the caller's membership, never from the query — a customer
   * asks about its own orders, and an org id in the filter would be a way to ask about someone
   * else's. `sellerOrgId` IS a filter, because "orders from this vendor" is a question the buyer
   * is entitled to ask about its own orders.
   */
  const listOrders = async (
    scope: OrderScope,
    query: ListOrdersQuery,
  ): Promise<OrderList> => {
    const { limit, offset } = query;
    // `scope` goes in AFTER the spread, deliberately. The query carries `sellerOrgId` and
    // `buyerOrgId` as counterparty filters, and one of those names the same column the scope
    // pins; spreading last would let a query parameter overwrite the caller's own side.
    const { rows, total } = await repo.list({ ...query, scope });
    return {
      orders: rows.map(toOrderSummary),
      pagination: { total, limit, offset },
    };
  };

  /**
   * One order with its per-line fulfilment, its shipments and its payment schedule (docs/29 C2).
   *
   * Only the HEADER read is org-scoped, and that is deliberate: it is what proves the order belongs
   * to the caller, so the three child reads key on `orderId` alone. A reviewer should flag an
   * unscoped `where order_id = $1` — the answer is that it is unreachable until the line above has
   * already returned a row for this buyer. Same shape `payment.order.repository.findDetail` uses.
   *
   * A cross-org id is a 404, not a 403 — the endpoint must not confirm that a row it won't return
   * exists.
   */
  const getOrder = async (
    scope: OrderScope,
    orderId: string,
  ): Promise<OrderFulfilmentDetail> => {
    const header = await repo.findDetail(scope, orderId);
    if (!header) throw createError(404, 'Order not found');

    // Independent of each other, so fetched together. Not a snapshot — a shipment created between
    // them would show in one and not the other. Accepted: this is a read-only, non-financial view,
    // and the same is true of the payments detail read it mirrors.
    const [lines, shipments, installments] = await Promise.all([
      repo.listLineFulfilment(orderId),
      repo.listShipments(orderId),
      repo.listInstallments(orderId),
    ]);

    return toOrderFulfilmentDetail({
      header,
      lines,
      shipments,
      installments,
      allowedActions: orderActions(scope, header, lines),
    });
  };

  /**
   * One consignment of one order (docs/29 C5).
   *
   * Nested under the order deliberately: the customer reaches a shipment by opening the order it
   * belongs to, and passing `orderId` scopes the lookup instead of trusting a bare shipment id.
   *
   * `orderPayment` is ORDER-level, so `dispatchedValue` is re-derived from the order's lines using
   * the same aggregation C2 exposes — one definition of "dispatched value", not a second one that
   * would quietly disagree with the order screen the customer just came from.
   */
  const getShipment = async (
    scope: OrderScope,
    orderId: string,
    shipmentId: string,
  ): Promise<ShipmentDetail> => {
    const header = await repo.findShipmentDetail(scope, orderId, shipmentId);
    if (!header) throw createError(404, 'Shipment not found');

    const [items, events, lines, installments] = await Promise.all([
      repo.listShipmentItems(shipmentId),
      repo.listShipmentEvents(shipmentId),
      repo.listLineFulfilment(orderId),
      repo.listInstallments(orderId),
    ]);

    const dispatchedValue = lines.reduce(
      (total, line) => total + line.dispatchedQty * line.unitAmount,
      0,
    );
    // The GATE's shortfall, not raw arithmetic: under `on_delivery` nothing is being withheld, so
    // it is zero however far the money is behind (docs/28 §7.1).
    const coverageShortfall =
      header.releaseRule === 'before_dispatch'
        ? Math.max(0, dispatchedValue - header.amountPaid)
        : 0;

    const hasUnpaidInstallment = installments.some(
      (row) => row.status !== 'paid' && row.status !== 'cancelled',
    );

    return toShipmentDetail({
      header,
      items,
      events,
      orderPayment: {
        releaseRule: header.releaseRule,
        amountPaid: header.amountPaid,
        dispatchedValue,
        coverageShortfall,
      },
      allowedActions:
        scope.side === 'seller'
          ? vendorActions(header.status)
          : customerActions(header.status, hasUnpaidInstallment),
    });
  };

  return { listOrders, getOrder, getShipment };
};

/**
 * What the caller may do to the ORDER itself. Only one action exists: the vendor creating the next
 * consignment (V3).
 *
 * Gated on there being something to create, not merely on who is asking. The published example
 * shows `["create_shipment"]` unconditionally, but an order with every unit already allocated —
 * or one that is closed, cancelled or expired — would then advertise a button V3 refuses with
 * `SHIPMENT_OVER_ALLOCATED` or `ORDER_NOT_OPEN`. The point of sending actions from the server is
 * that the client does not re-derive the state machine, so offering an impossible one defeats it.
 *
 * `remainingQtyOf` is shared with the response field rather than restated here: the button and the
 * number behind it must never disagree.
 *
 * A held order (`held_at`) still allows this — a hold refuses DISPATCH, not planning (docs/28 §3.3).
 */
const orderActions = (
  scope: OrderScope,
  header: OrderDetailHeaderRow,
  lines: OrderLineFulfilmentRow[],
): OrderFulfilmentDetail['allowedActions'] => {
  // A customer never creates shipments (docs/29 §12.5).
  if (scope.side !== 'seller') return [];
  // draft is not yet payable; closed / cancelled / expired are over.
  if (header.status !== 'open') return [];
  return lines.some((line) => remainingQtyOf(line) > 0) ? ['create_shipment'] : [];
};

/**
 * The VENDOR column of the action matrix (docs/29 §12.7) — the five `action` values the transition
 * endpoint accepts at this status, plus `edit` while the consignment is still mutable.
 *
 * Deliberately omits `attach_document` (deferred, D15) and `update_tracking` / `add_event`
 * (Phase 3b): an action list is only useful if every entry is one the server will accept.
 *
 * `delivered` is the vendor's last stop — what happens next is the customer's inspection (C7), and
 * `received` / `returned` / `cancelled` are terminal for both sides.
 */
const vendorActions = (
  status: ShipmentDetail['status'],
): ShipmentDetail['allowedActions'] => {
  switch (status) {
    case 'draft':
      return ['edit', 'ready', 'cancel'];
    case 'ready_to_dispatch':
      return ['edit', 'dispatch', 'cancel'];
    case 'dispatched':
      return ['deliver', 'return'];
    default:
      return [];
  }
};

/**
 * The customer column of the action matrix (docs/29 §12.7), as a function so the screen never has
 * to re-derive the state machine.
 *
 * `draft` and `ready_to_dispatch` are the vendor's to act on; `returned` and `cancelled` are over.
 * `pay_installment` appears wherever the schedule still has an unpaid row — it is the one action
 * that depends on the money rather than on the consignment.
 */
const customerActions = (
  status: ShipmentDetail['status'],
  hasUnpaidInstallment: boolean,
): ShipmentDetail['allowedActions'] => {
  const pay = hasUnpaidInstallment ? (['pay_installment'] as const) : [];
  switch (status) {
    case 'ready_to_dispatch':
      return [...pay];
    case 'dispatched':
      return ['report_issue', ...pay];
    case 'delivered':
      return ['receive', 'report_issue', ...pay];
    case 'received':
      return ['report_issue', ...pay];
    // draft — the vendor is still planning it; returned / cancelled — nothing left to do.
    default:
      return [];
  }
};

export type OrdersService = ReturnType<typeof createOrdersService>;
