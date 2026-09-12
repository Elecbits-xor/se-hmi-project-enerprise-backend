import createError from 'http-errors';
import { toOrderFulfilmentDetail, toOrderSummary } from './orders.dto.js';
import type { OrdersRepository } from './orders.repository.js';
import type {
  ListOrdersQuery,
  OrderFulfilmentDetail,
  OrderList,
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
    buyerOrgId: string,
    query: ListOrdersQuery,
  ): Promise<OrderList> => {
    const { limit, offset } = query;
    const { rows, total } = await repo.list({ buyerOrgId, ...query });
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
    buyerOrgId: string,
    orderId: string,
  ): Promise<OrderFulfilmentDetail> => {
    const header = await repo.findDetail(buyerOrgId, orderId);
    if (!header) throw createError(404, 'Order not found');

    // Independent of each other, so fetched together. Not a snapshot — a shipment created between
    // them would show in one and not the other. Accepted: this is a read-only, non-financial view,
    // and the same is true of the payments detail read it mirrors.
    const [lines, shipments, installments] = await Promise.all([
      repo.listLineFulfilment(orderId),
      repo.listShipments(orderId),
      repo.listInstallments(orderId),
    ]);

    return toOrderFulfilmentDetail({ header, lines, shipments, installments });
  };

  return { listOrders, getOrder };
};

export type OrdersService = ReturnType<typeof createOrdersService>;
