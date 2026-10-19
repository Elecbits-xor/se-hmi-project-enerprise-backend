/**
 * Public surface of the facilities module: two routers and their OpenAPI registrations.
 *
 * `facilitiesRoutes` covers the sites and buildings (plant, warehouse); `storageRoutes` covers
 * the grid inside a building (zone → aisle → rack → shelf → bin). One module because they are
 * one geography — a bin is the bottom of what a plant is the top of — and two routers because
 * they are mounted at different paths.
 *
 * Both are mounted on the customer AND vendor trees: a facility is org-scoped, not
 * portal-scoped (see facilities.routes.ts, storage.routes.ts).
 */
export { facilitiesRoutes } from './facilities.routes.js';
export { registerFacilitiesDocs } from './facilities.docs.js';
export { storageRoutes } from './storage.routes.js';
export { registerStorageDocs } from './storage.docs.js';
export { registerStorageRulesDocs } from './storage-rules.docs.js';
