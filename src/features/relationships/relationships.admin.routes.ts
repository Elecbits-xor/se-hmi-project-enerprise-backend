import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadAdminOrgAccess } from '../../middleware/authorize.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { relationshipsController } from './relationships.controller.js';
import { listPartnersQuerySchema } from './relationships.schema.js';

/**
 * Counterparties for the ADMIN portal — mounted at /api/v1/admin/orgs/:orgId.
 *
 *   GET /customers              the orgs that source FROM this one
 *   GET /vendors                the orgs this one sources from
 *   GET /vendors/:vendorOrgId   one vendor's detail — the same read the customer portal uses
 *
 * Both sides on one tree, which is the point of the console: the customer portal can only show
 * vendors and the vendor portal only customers, because each is scoped to the face it belongs
 * to. An admin is neither face and sees the org's whole address book.
 *
 * The service underneath is the same one both portals use, unchanged — it already takes the org
 * as an argument and reads `org_relationships` from whichever end is asked for. Only the gate
 * differs: `loadAdminOrgAccess` proves the caller administers this org, rather than proving a
 * particular face of it.
 */
export const adminCustomersRoutes = Router({ mergeParams: true });

adminCustomersRoutes.use(authenticate, loadAdminOrgAccess);
adminCustomersRoutes.get(
  '/',
  validateQuery(listPartnersQuerySchema),
  relationshipsController.listCustomers,
);

export const adminVendorsRoutes = Router({ mergeParams: true });

adminVendorsRoutes.use(authenticate, loadAdminOrgAccess);
adminVendorsRoutes.get(
  '/',
  validateQuery(listPartnersQuerySchema),
  relationshipsController.listVendors,
);

// Keyed by the vendor org id, same as the customer tree. The controller reads the caller's org
// off the membership `loadAdminOrgAccess` already set, so this is the same read, not a new one.
adminVendorsRoutes.get('/:vendorOrgId', relationshipsController.getVendorDetail);
