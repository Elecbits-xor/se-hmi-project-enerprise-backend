/**
 * Public surface of the UOM module: the neutral and platform routers, their OpenAPI registration,
 * and the service factory.
 *
 * The service is exported as well as the routers because `resolveUsable` is the gate other
 * features call before storing a unit on a line — quotes, orders, receipts — so the "does that
 * unit exist, and is it still in service" check has exactly one implementation rather than one
 * per caller (see uom.service.ts).
 *
 * The repository and the default-unit helpers are exported for the same reason: checkout freezes
 * a unit onto every order line it bills, and a contributor reaching for the catalogue directly
 * is how the four of them ended up with four copies of one code string (see uom.defaults.ts).
 */
export { uomRoutes } from './uom.neutral.routes.js';
export { platformUomRoutes } from './uom.platform.routes.js';
export { registerUomDocs } from './uom.docs.js';
export { createUomService } from './uom.service.js';
export { createUomRepository } from './uom.repository.js';
export { DEFAULT_UOM_CODE, resolveDefaultUom } from './uom.defaults.js';
export type { UomService } from './uom.service.js';
export type { Uom, UomCounts, UomList } from './uom.types.js';
