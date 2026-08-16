import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { relationshipsController } from './relationships.controller.js';
import { listVendorsQuerySchema } from './relationships.schema.js';

/**
 * Customer-side relationship routes, mounted at /api/v1/customer/orgs/:orgId/vendors.
 *
 *   GET /   a page of the caller's vendors (search, status filter, paging)
 *
 * Org-scoped: `loadMembership` resolves the caller's membership for the path `:orgId`, and
 * the controller uses that membership's orgId as the customer side of the link. Any member
 * of the org may read the vendor list.
 */
export const customerVendorRoutes = Router({ mergeParams: true });

customerVendorRoutes.use(authenticate, loadMembership);

customerVendorRoutes.get(
  '/',
  validateQuery(listVendorsQuerySchema),
  relationshipsController.listVendors,
);
