/**
 * Public surface of the inward (receiving) module: the router and its OpenAPI registration.
 *
 * Customer tree only — see inward.routes.ts for why the vendor face does not mount this. The GRN
 * document is its own feature; only its create is nested on this router.
 */
export { inwardRoutes } from './inward.routes.js';
export { registerInwardDocs } from './inward.docs.js';
export {
  createInwardLineCategoriesService,
  type InwardLineCategoriesService,
  type LineCategory,
} from './inward.line-categories.service.js';
