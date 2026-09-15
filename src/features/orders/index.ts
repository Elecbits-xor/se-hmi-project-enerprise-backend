/**
 * Public surface of the orders module — the GOODS view of an order: where it stands, what has
 * shipped, what is still owed in units (docs/28, docs/29 §12.5).
 *
 * Distinct from `features/payments`, which owns the same rows' MONEY view and, uniquely, their
 * creation: checkout is still the only thing that writes an ORDER. This module writes the goods
 * moved against one — consignments, their allocations and their timeline — and never the order
 * itself, which is why the allocation ceiling (docs/28 §5.7) is the invariant it has to hold.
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
  AddShipmentEventInput,
  AddressSnapshot,
  CreateShipmentInput,
  ListOrdersQuery,
  OrderFulfilmentDetail,
  OrderLineFulfilment,
  OrderList,
  OrderSummary,
  ShipmentDetail,
  ShipmentItem,
  ShipmentSummary,
  TransitionShipmentInput,
  UpdateShipmentInput,
  UpdateShipmentTrackingInput,
} from './orders.schema.js';
