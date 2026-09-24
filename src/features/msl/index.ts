/**
 * Public surface of the MSL module: the neutral and platform routers, their OpenAPI registration,
 * and the service factory.
 *
 * The service is exported because `resolveUsable` is the gate anything storing a level calls, and
 * the repository's `findAllByCode` is what the enrichment worker resolves a whole run against.
 */
export { mslRoutes } from './msl.neutral.routes.js';
export { platformMslRoutes } from './msl.platform.routes.js';
export { registerMslDocs } from './msl.docs.js';
export { createMslService } from './msl.service.js';
export type { MslService } from './msl.service.js';
export { mslCodeFromSupplier, mslCodeOf } from './msl.code.js';
export type { MslLevel, MslLevelList } from './msl.types.js';
