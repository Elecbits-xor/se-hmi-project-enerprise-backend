import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { relationshipsController } from './relationships.controller.js';
import { listPartnersQuerySchema } from './relationships.schema.js';

/**
 * Vendor-portal relationship route — the vendor's customers, mounted at
 * /api/v1/vendor/orgs/:orgId/customers. The customer-side mirror (its vendor list + remove)
 * is in relationships.routes.ts; both drive the same controller.
 *
 *   GET /   a page of the orgs that source from this vendor — any member
 *
 * These are the same `org_relationships` rows the customer tree reads as its vendor list,
 * read from the other end — not a mirrored table, and not a second query (the repository's
 * `listPartners` takes which side to read from). Which end this is comes from the tree the
 * route is mounted under, never from the request.
 *
 * Read-only for now: ending a link is the customer's action
 * (`/customer/orgs/:orgId/vendors/:id/remove`), since the customer is the one who asked for
 * it. A vendor-side remove can be added here if that changes.
 */
export const vendorCustomerRoutes = Router({ mergeParams: true });

vendorCustomerRoutes.use(authenticate, loadMembership);

vendorCustomerRoutes.get(
  '/',
  checkPermission(PERMISSIONS.CUSTOMER_LINK.VIEW),
  validateQuery(listPartnersQuerySchema),
  relationshipsController.listCustomers,
);
