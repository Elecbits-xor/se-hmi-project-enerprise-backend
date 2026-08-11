import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { paymentController } from './payment.controller.js';
import { requirePaymentsConfigured } from './payment.middleware.js';
import { checkoutSchema, verifyPaymentSchema } from './payment.schema.js';

/**
 * Payment routes (mounted at /api/v1/customer/orgs/:orgId/payments).
 *
 *   POST /checkout            create an order + PI and the provider order for the first part
 *   POST /verify             verify the browser success callback (signature) — optimistic
 *   GET  /project/:projectId a project's whole payment summary (checkout gate)
 *   GET  /:id                poll a payment's status
 *
 * Protected: the caller must present a valid access token and be a member of the org in
 * the path. The webhook is deliberately NOT here — it is public and provider-signed (see
 * payment.webhook.routes.ts).
 */
export const paymentRoutes = Router({ mergeParams: true });

// authenticate -> loadMembership -> configured guard, so every payment endpoint 503s in
// one place when the provider has no keys (rather than each service re-checking).
paymentRoutes.use(authenticate, loadMembership, requirePaymentsConfigured);

paymentRoutes.post('/checkout', validateBody(checkoutSchema), paymentController.checkout);
paymentRoutes.post(
  '/verify',
  validateBody(verifyPaymentSchema),
  paymentController.verify,
);
// More specific path first so it isn't shadowed by the single-segment /:id route.
paymentRoutes.get('/project/:projectId', paymentController.getProjectPaymentSummary);
paymentRoutes.get('/:id', paymentController.getPayment);
