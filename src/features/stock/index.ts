/**
 * Public surface of the stock feature: the router, its OpenAPI registration, and the posting
 * path other features call.
 *
 * The service and repository are exported because receiving and inspection post through them —
 * the IQC release and the GRN cancellation build legs and hand them to `postTransaction`, which
 * is the only code in this repository permitted to change a quantity.
 */
export { stockRoutes } from './stock.routes.js';
export { registerStockDocs } from './stock.docs.js';
// What a project shared with a vendor needs, against the vendor's stock.
export { stockDemandRoutes } from './stock.demand.routes.js';
export { registerStockDemandDocs } from './stock.demand.docs.js';
// Stock a vendor sets aside by hand for a project shared with it.
export { stockReservationRoutes } from './stock.reservation.routes.js';
export { registerStockReservationDocs } from './stock.reservation.docs.js';
export { releaseExpiredReservations } from './stock.reservation.service.js';
// Stock leaving with a vendor's consignment and coming back on a return, inside the shipment's
// own transaction.
export { issueStockForShipment, returnStockForShipment } from './stock.shipment.js';
export { createStockRepository, type StockRepository } from './stock.repository.js';
export { createStockService, type StockService } from './stock.service.js';
export type {
  PendingPutaway,
  PostStockInput,
  PostStockResult,
  StockLeg,
  StockPosition,
} from './stock.types.js';
