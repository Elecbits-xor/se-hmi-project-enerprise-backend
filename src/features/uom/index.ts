/**
 * Public surface of the UOM module: the neutral and platform routers, their OpenAPI registration,
 * and the service factory.
 *
 * The service is exported as well as the routers because `resolveUsable` is the gate other
 * features call before storing a unit on a line — quotes, orders, receipts — so the "does that
 * unit exist, and is it still in service" check has exactly one implementation rather than one
 * per caller (see uom.service.ts).
 */
export { uomRequestRoutes, uomRoutes } from './uom.neutral.routes.js';
export { platformUomRequestRoutes, platformUomRoutes } from './uom.platform.routes.js';
export { registerUomDocs } from './uom.docs.js';
export { createUomService } from './uom.service.js';
export type { UomService } from './uom.service.js';
export type { Uom, UomCounts, UomList, UomRequest, UomRequestList } from './uom.types.js';
