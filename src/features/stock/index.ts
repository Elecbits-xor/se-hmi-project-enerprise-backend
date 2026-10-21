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
// What a project needs against stock: a vendor's shared projects, and an org's own.
export { stockDemandRoutes } from './stock.demand.routes.js';
export { ownedStockDemandRoutes } from './stock.demand.owned.routes.js';
export { registerStockDemandDocs } from './stock.demand.docs.js';
export { createStockRepository, type StockRepository } from './stock.repository.js';
export { createStockService, type StockService } from './stock.service.js';
export type {
  PendingPutaway,
  PostStockInput,
  PostStockResult,
  StockLeg,
  StockPosition,
} from './stock.types.js';
