/**
 * Public surface of the GRN module: the router and its OpenAPI registration.
 *
 * `POST /inwards/:id/grns` is mounted by the inward feature rather than here — creating a document
 * is the one operation that belongs to a receipt — but it is documented with the rest of the
 * document's paths in `grn.docs.ts`.
 */
export { grnRoutes } from './grn.routes.js';
export { registerGrnDocs } from './grn.docs.js';
