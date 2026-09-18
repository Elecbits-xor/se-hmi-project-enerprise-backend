import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { billingController } from './billing.controller.js';
import {
  createAddressSchema,
  createBillingProfileSchema,
  listAddressesQuerySchema,
  updateAddressSchema,
  updateBillingProfileSchema,
} from './billing.schema.js';

/**
 * Billing routes (mounted under /api/v1/customer/orgs/:orgId).
 *
 *   /billing-profiles       the org's tax identity + registered billing address
 *   /addresses              the org's shipping addresses
 *
 * Both are full CRUD (create / list / get / update / delete). Protected: a valid access
 * token + membership of the org in the path. Checkout snapshots these, so they must exist
 * before a checkout can reference them.
 */
export const billingRoutes = Router({ mergeParams: true });

billingRoutes.use(authenticate, loadMembership);

// Billing profiles
billingRoutes.post(
  '/billing-profiles',
  checkPermission(PERMISSIONS.BILLING_PROFILE.CREATE),
  validateBody(createBillingProfileSchema),
  billingController.createBillingProfile,
);
billingRoutes.get(
  '/billing-profiles',
  checkPermission(PERMISSIONS.BILLING_PROFILE.VIEW),
  billingController.listBillingProfiles,
);
billingRoutes.get(
  '/billing-profiles/:id',
  checkPermission(PERMISSIONS.BILLING_PROFILE.VIEW),
  billingController.getBillingProfile,
);
billingRoutes.patch(
  '/billing-profiles/:id',
  checkPermission(PERMISSIONS.BILLING_PROFILE.UPDATE),
  validateBody(updateBillingProfileSchema),
  billingController.updateBillingProfile,
);
billingRoutes.delete(
  '/billing-profiles/:id',
  checkPermission(PERMISSIONS.BILLING_PROFILE.DELETE),
  billingController.deleteBillingProfile,
);

// Shipping addresses
billingRoutes.post(
  '/addresses',
  checkPermission(PERMISSIONS.ADDRESS.CREATE),
  validateBody(createAddressSchema),
  billingController.createAddress,
);
billingRoutes.get(
  '/addresses',
  checkPermission(PERMISSIONS.ADDRESS.VIEW),
  validateQuery(listAddressesQuerySchema),
  billingController.listAddresses,
);
billingRoutes.get(
  '/addresses/:id',
  checkPermission(PERMISSIONS.ADDRESS.VIEW),
  billingController.getAddress,
);
billingRoutes.patch(
  '/addresses/:id',
  checkPermission(PERMISSIONS.ADDRESS.UPDATE),
  validateBody(updateAddressSchema),
  billingController.updateAddress,
);
billingRoutes.delete(
  '/addresses/:id',
  checkPermission(PERMISSIONS.ADDRESS.DELETE),
  billingController.deleteAddress,
);
