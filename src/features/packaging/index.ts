/**
 * Public surface of the packaging module: the neutral and platform routers, their OpenAPI
 * registration, and the service factory.
 *
 * The service is exported as well as the routers because `resolveUsable` is the gate other
 * features will call before storing a packaging on a line — a receipt, a stock row — so the "does
 * that form exist, and is it still in service" check has one implementation rather than one per
 * caller.
 */
export { packagingRoutes } from './packaging.neutral.routes.js';
export { platformPackagingRoutes } from './packaging.platform.routes.js';
export { registerPackagingDocs } from './packaging.docs.js';
export { createPackagingService } from './packaging.service.js';
export type { PackagingService } from './packaging.service.js';
export type { Packaging, PackagingList } from './packaging.types.js';
