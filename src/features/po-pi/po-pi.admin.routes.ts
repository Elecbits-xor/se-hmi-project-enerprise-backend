import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadAdminOrgAccess } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { poPiController } from './po-pi.controller.js';
import { poPiListQuerySchema } from './po-pi.schema.js';

/**
 * Admin-console PO→PI routes, mounted at /api/v1/admin/orgs/:orgId/po.
 *
 *   GET /                              every agreement this org is a party to, either end
 *   GET /projects/:projectId           that project's agreements, read-only
 *
 * The omissions are the design. The two portal trees have four verbs each because
 * each of them is a PARTY: the customer issues the PO and answers the PI, the vendor answers the
 * PO and issues the PI. Those are commitments made by a side, and the console is not one — it
 * administers the org, which is the customer on some of these agreements and the vendor on
 * others. So it reads the union and leaves acting to the face that is actually committing, which
 * is also the face whose owner gate the write is behind.
 *
 * `loadAdminOrgAccess` rather than `loadMembership`: admin is a door, not a face. It still
 * resolves a real membership, so `checkPermission` below reads real grants.
 */
export const adminPoPiRoutes = Router({ mergeParams: true });

adminPoPiRoutes.use(authenticate, loadAdminOrgAccess);

adminPoPiRoutes.get(
  '/',
  checkPermission(PERMISSIONS.PO.VIEW),
  validateQuery(poPiListQuerySchema),
  poPiController.listForAdmin,
);
adminPoPiRoutes.get(
  '/projects/:projectId',
  checkPermission(PERMISSIONS.PO.VIEW),
  poPiController.getForAdmin,
);
