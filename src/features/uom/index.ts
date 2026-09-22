/**
 * Public surface of the UOM module: the org-scoped router, its OpenAPI registration, and the
 * service factory.
 *
 * The service is exported as well as the router because `resolveUsable` is the gate other
 * features call before storing a unit on a line — orders, invoices, inward, inventory — so the
 * "does this org have that unit, and is it still in service" check has exactly one
 * implementation rather than one per caller (see uom.service.ts).
 */
export { uomRoutes } from './uom.routes.js';
export { registerUomDocs } from './uom.docs.js';
export { createUomService } from './uom.service.js';
export type { UomService } from './uom.service.js';
export type { Uom, UomCounts, UomList } from './uom.types.js';
