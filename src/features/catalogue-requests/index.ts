/**
 * Public surface of the catalogue-requests module: the neutral and platform routers, and their
 * OpenAPI registration.
 *
 * One module for both platform catalogues — the units and the packagings — because an
 * organization's ask is the same conversation either way, and staff work one queue.
 */
export { catalogueRequestRoutes } from './catalogue-request.neutral.routes.js';
export { platformCatalogueRequestRoutes } from './catalogue-request.platform.routes.js';
export { registerCatalogueRequestDocs } from './catalogue-request.docs.js';
export type {
  CatalogueRequest,
  CatalogueRequestApproval,
  CatalogueRequestList,
} from './catalogue-request.types.js';
