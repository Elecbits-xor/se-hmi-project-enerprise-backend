import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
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
  checkPermission('billing-profile:create'),
  validateBody(createBillingProfileSchema),
  billingController.createBillingProfile,
);
billingRoutes.get(
  '/billing-profiles',
  checkPermission('billing-profile:view'),
  billingController.listBillingProfiles,
);
billingRoutes.get(
  '/billing-profiles/:id',
  checkPermission('billing-profile:view'),
  billingController.getBillingProfile,
);
billingRoutes.patch(
  '/billing-profiles/:id',
  checkPermission('billing-profile:update'),
  validateBody(updateBillingProfileSchema),
  billingController.updateBillingProfile,
);
billingRoutes.delete(
  '/billing-profiles/:id',
  checkPermission('billing-profile:delete'),
  billingController.deleteBillingProfile,
);

// Shipping addresses
billingRoutes.post(
  '/addresses',
  checkPermission('address:create'),
  validateBody(createAddressSchema),
  billingController.createAddress,
);
billingRoutes.get(
  '/addresses',
  checkPermission('address:view'),
  validateQuery(listAddressesQuerySchema),
  billingController.listAddresses,
);
billingRoutes.get(
  '/addresses/:id',
  checkPermission('address:view'),
  billingController.getAddress,
);
billingRoutes.patch(
  '/addresses/:id',
  checkPermission('address:update'),
  validateBody(updateAddressSchema),
  billingController.updateAddress,
);
billingRoutes.delete(
  '/addresses/:id',
  checkPermission('address:delete'),
  billingController.deleteAddress,
);
