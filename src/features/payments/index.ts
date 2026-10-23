/**
 * Public surface of the payments feature: the org-scoped router, the public webhook
 * router, and the docs registrar. Everything else (services, repositories, provider) is
 * internal — other features integrate via the checkout contributor registry, not by
 * importing the payment core directly.
 */
export { paymentRoutes } from './payment.routes.js';
export { vendorPaymentRoutes } from './payment.vendor.routes.js';
export { paymentWebhookRoutes } from './payment.webhook.routes.js';
export { registerPaymentDocs } from './payment.docs.js';
