/**
 * Public surface of the RFQ-share module: the customer router and the doc registration.
 *
 * The gate the quote features consume — `createRfqService(...).resolveInvitedVendor` — is
 * exported via its factory + repository so fab/assembly can wire it from their own request
 * scope (same DI pattern as everywhere).
 */
export { customerRfqRoutes } from './rfq.routes.js';
export { vendorRfqRoutes } from './rfq.vendor.routes.js';
export { registerRfqDocs } from './rfq.docs.js';
export { createRfqService } from './rfq.service.js';
export type { RfqService } from './rfq.service.js';
export { createRfqRepository } from './rfq.repository.js';
export type { RfqRepository } from './rfq.repository.js';
