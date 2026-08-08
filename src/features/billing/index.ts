/**
 * Public surface of the billing feature: the org-scoped router and the docs registrar, plus
 * the repository (billing profiles + shipping addresses) — checkout reuses it to read the
 * records it snapshots, so these tables have a single data-access owner.
 */
export { billingRoutes } from './billing.routes.js';
export { registerBillingDocs } from './billing.docs.js';
export { createBillingRepository, type BillingRepository } from './billing.repository.js';
