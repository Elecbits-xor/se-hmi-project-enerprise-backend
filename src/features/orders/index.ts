/**
 * Public surface of the orders module — the GOODS view of an order: where it stands, what has
 * shipped, what is still owed in units (docs/28, docs/29 §12.5).
 *
 * Distinct from `features/payments`, which owns the same rows' MONEY view and, uniquely, their
 * creation: checkout is the only thing that writes an order. Nothing here writes at all.
 *
 * Other code imports from here, not from the individual files.
 */
export { ordersRoutes } from './orders.routes.js';
export { vendorOrdersRoutes } from './orders.vendor.routes.js';
export { registerOrdersDocs } from './orders.docs.js';
// `shipmentSummarySchema` is exported as a VALUE because C4 and C5 must reuse this exact component
// rather than declaring a second one under the same OpenAPI name.
export { shipmentSummarySchema } from './orders.schema.js';
export type {
  AddressSnapshot,
  ListOrdersQuery,
  OrderFulfilmentDetail,
  OrderLineFulfilment,
  OrderList,
  OrderSummary,
  ShipmentDetail,
  ShipmentItem,
  ShipmentSummary,
} from './orders.schema.js';
