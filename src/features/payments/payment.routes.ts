import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { paymentController } from './payment.controller.js';
import { requirePaymentsConfigured } from './payment.middleware.js';
import {
  checkoutPreviewSchema,
  checkoutSchema,
  payInstallmentSchema,
  verifyPaymentSchema,
} from './payment.schema.js';

/**
 * Payment routes (mounted at /api/v1/customer/orgs/:orgId/payments).
 *
 *   POST /checkout                    create an order + the provider order for the first part
 *   POST /checkout/preview            what that would cost, creating nothing
 *   POST /installments/:id/pay        open the provider order for a later installment (2..N)
 *   POST /verify                      verify the browser success callback (signature)
 *   GET  /project/:projectId          a project's whole payment summary + its receipts
 *   GET  /receipts/:id                a single receipt's detail
 *   GET  /:id                         poll a payment's status
 *
 * Protected: the caller must present a valid access token and be a member of the org in
 * the path. The webhook is deliberately NOT here — it is public and provider-signed (see
 * payment.webhook.routes.ts).
 */
export const paymentRoutes = Router({ mergeParams: true });

// authenticate -> loadMembership -> configured guard, so every payment endpoint 503s in
// one place when the provider has no keys (rather than each service re-checking).
paymentRoutes.use(authenticate, loadMembership, requirePaymentsConfigured);

paymentRoutes.post(
  '/checkout',
  checkPermission(PERMISSIONS.PAYMENT.CREATE),
  validateBody(checkoutSchema),
  paymentController.checkout,
);
/*
 * Priced before the checkout below it, and guarded by the same permission: it reads back what
 * this basket would be charged, which is the buyer's own commercial figure and not something to
 * widen access to. Creates nothing — see the service.
 *
 * Declared AFTER `/checkout` deliberately. Express matches in order and these are distinct
 * paths, so the order is cosmetic today; it stops being cosmetic the moment someone adds a
 * `/checkout/:something` parameterised route between them.
 */
paymentRoutes.post(
  '/checkout/preview',
  checkPermission(PERMISSIONS.PAYMENT.CREATE),
  validateBody(checkoutPreviewSchema),
  paymentController.checkoutPreview,
);
paymentRoutes.post(
  '/installments/:installmentId/pay',
  checkPermission(PERMISSIONS.PAYMENT.CREATE),
  validateBody(payInstallmentSchema),
  paymentController.payInstallment,
);
paymentRoutes.post(
  '/verify',
  checkPermission(PERMISSIONS.PAYMENT.CREATE),
  validateBody(verifyPaymentSchema),
  paymentController.verify,
);
// More specific paths first so they aren't shadowed by the single-segment /:id route.
paymentRoutes.get(
  '/project/:projectId',
  checkPermission(PERMISSIONS.PAYMENT.VIEW),
  paymentController.getProjectPaymentSummary,
);
paymentRoutes.get(
  '/receipts/:id',
  checkPermission(PERMISSIONS.RECEIPT.VIEW),
  paymentController.getReceipt,
);
paymentRoutes.get(
  '/:id',
  checkPermission(PERMISSIONS.PAYMENT.VIEW),
  paymentController.getPayment,
);
