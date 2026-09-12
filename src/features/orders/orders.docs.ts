import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  listOrdersQuerySchema,
  orderFulfilmentDetailSchema,
  orderListSchema,
} from './orders.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });
const orderParam = z.object({
  orgId: z.string().uuid(),
  orderId: z.string().uuid(),
});

/**
 * OpenAPI registration for the customer's order reads (docs/29 C1).
 *
 * The vendor tree will register the same shape under `/vendor/orgs/{orgId}/orders` when V1
 * lands — the same commercial document seen from the selling side.
 */
export const registerOrdersDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/orders',
    tags: ['Orders'],
    summary: "This org's orders, with payment and fulfilment status (filterable, paged)",
    description:
      'Every order this org has placed, newest first — one per vendor per project, since a ' +
      'project sourced from several vendors is several commercial documents.\n\n' +
      '**An order now answers three independent questions, and each filters separately:**\n\n' +
      '| Filter | Axis | Values |\n' +
      '| --- | --- | --- |\n' +
      '| `status` | Is the agreement running? | `draft` · `open` · `closed` · `cancelled` · `expired` |\n' +
      '| `paymentStatus` | How much money arrived? | `unpaid` · `partially_paid` · `paid` |\n' +
      '| `fulfilmentStatus` | How far have the goods got? | `unfulfilled` → `received` |\n\n' +
      'They are genuinely independent: "fully paid but nothing shipped" is ' +
      '`?paymentStatus=paid&fulfilmentStatus=unfulfilled`, a state the single status enum this ' +
      'replaced could not express at all.\n\n' +
      '**There is no separate "orders on this project" endpoint** — that is `?projectId=`. ' +
      'Likewise `?sellerOrgId=` for one vendor, and `?search=` over the order number.\n\n' +
      '`shipments` on each row are COUNTS, not rows: enough to render "3 shipments, 1 in ' +
      'transit" without making a page of orders an unbounded read. Cancelled consignments are ' +
      'excluded from the total — they released their allocation and are not in flight. The ' +
      'shipments themselves are on the order detail and the shipment list.\n\n' +
      'Money is integer **paise**, as everywhere else on this API.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listOrdersQuerySchema },
    responses: {
      200: jsonResponse('A page of orders', orderListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/orders/{orderId}',
    tags: ['Orders'],
    summary:
      'One order: per-line delivered / accepted quantity, shipments, and the schedule',
    description:
      'The whole picture for a single order — what was bought, what has physically moved, and ' +
      'what has been paid. The vendor returns this same document from its own tree; only ' +
      '`allowedActions` differs.\n\n' +
      '**Per-line quantities are derived** by aggregating the consignments, so they answer ' +
      '"where are my goods" without a second call:\n\n' +
      '| Field | Means |\n' +
      '| --- | --- |\n' +
      '| `orderedQty` | What was bought |\n' +
      '| `cancelledQty` | Short-closed — agreed never to ship |\n' +
      '| `allocatedQty` | Committed to a consignment, **including drafts** |\n' +
      '| `dispatchedQty` | Has left the vendor (still counted once delivered or received) |\n' +
      '| `deliveredQty` | Has arrived |\n' +
      "| `acceptedQty` / `rejectedQty` | Outcome of the customer's inspection |\n" +
      '| `remainingQty` | `orderedQty − cancelledQty − allocatedQty` |\n\n' +
      '**Two things that look like bugs and are not.**\n\n' +
      '1. **A draft shipment reduces `remainingQty`** even though nothing has left the building. ' +
      'That is the point: the quantity is spoken for, and two people planning consignments at ' +
      'the same time must not both be told it is free.\n' +
      '2. **`shipmentList` can be longer than `shipments.total`.** The list is the history and ' +
      'keeps cancelled and returned consignments; the counts describe what is in flight, and a ' +
      'cancelled consignment released its quantity back to `remainingQty`.\n\n' +
      "`value` is the same quantities in money, at each line's frozen unit price. `installments` " +
      "is the customer's own payment schedule, exactly as chosen at checkout — a shipment never " +
      'creates or reorders one, so money and goods are read side by side rather than joined.\n\n' +
      '`allowedActions` is **always empty here**: a customer does not create shipments.\n\n' +
      'A cross-org order id returns **404**, not 403 — the endpoint does not confirm that an ' +
      'order it will not return exists.',
    security: [{ bearerAuth: [] }],
    request: { params: orderParam },
    responses: {
      200: jsonResponse(
        'The order with its fulfilment detail',
        orderFulfilmentDetailSchema,
      ),
      400: errorResponse('Invalid order id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      404: errorResponse('Order not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
