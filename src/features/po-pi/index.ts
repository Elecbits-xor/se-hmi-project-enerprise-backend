/**
 * Public surface of the PO→PI approval module: the customer + vendor routers and the doc
 * registration. The service/repo are consumed via their factories where needed (e.g. the
 * un-select lock reads `findActiveByProject`).
 */
export { adminPoPiRoutes } from './po-pi.admin.routes.js';
export { customerPoPiRoutes } from './po-pi.routes.js';
export { vendorPoPiRoutes } from './po-pi.vendor.routes.js';
export { registerPoPiDocs } from './po-pi.docs.js';
export { createPoPiRepository } from './po-pi.repository.js';
export type { PoPiRepository } from './po-pi.repository.js';
