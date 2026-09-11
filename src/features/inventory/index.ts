/**
 * Public surface of the inventory module: the router and its OpenAPI registration.
 *
 * ONE router, mounted on both the customer and vendor trees — inventory is org-scoped,
 * not portal-scoped (see inventory.routes.ts).
 */
export { inventoryRoutes } from './inventory.routes.js';
export { registerInventoryDocs } from './inventory.docs.js';
