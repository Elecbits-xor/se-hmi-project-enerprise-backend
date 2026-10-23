import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { paymentController } from './payment.controller.js';
import { requirePaymentsConfigured } from './payment.middleware.js';

/**
 * Vendor payment routes (mounted at /api/v1/vendor/orgs/:orgId/payments).
 *
 *   GET /project/:projectId   what the customer has paid towards this vendor's orders on a project
 *   GET /receipts/:id         one receipt for an order this vendor sells
 *
 * Read-only: checkout, paying an installment and verifying are the buyer's, and stay on the
 * customer router. Every read is scoped by the order's SELLER, so a vendor sees its own orders
 * and never another vendor's on the same project.
 */
export const vendorPaymentRoutes = Router({ mergeParams: true });

// The same guard order as the customer router, so both 503 in one place without provider keys.
vendorPaymentRoutes.use(authenticate, loadMembership, requirePaymentsConfigured);

vendorPaymentRoutes.get(
  '/project/:projectId',
  checkPermission(PERMISSIONS.PAYMENT.VIEW),
  paymentController.getProjectPaymentSummaryForVendor,
);
vendorPaymentRoutes.get(
  '/receipts/:id',
  checkPermission(PERMISSIONS.RECEIPT.VIEW),
  paymentController.getReceiptForVendor,
);
