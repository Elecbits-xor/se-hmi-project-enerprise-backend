import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { ownedStockDemandController } from './stock.demand.controller.js';

/**
 * An org's own projects against its own stock (mounted at /customer/orgs/:orgId/stock/demand).
 *   GET /projects/:projectId               one project's requirement, line by line
 *   GET /projects/:projectId/to-buy.xlsx   that project's "to buy" lines as a spreadsheet
 *
 * The vendor router's twin, for the other reader: the same computation, scoped by ownership
 * instead of an RFQ share. Gated on stock view, since what it adds to the org's own project is
 * the org's own stock.
 */
export const ownedStockDemandRoutes = Router({ mergeParams: true });

ownedStockDemandRoutes.use(authenticate, loadMembership);

// Registered before `/projects/:projectId` for readability; the suffix keeps them distinct.
ownedStockDemandRoutes.get(
  '/projects/:projectId/to-buy.xlsx',
  checkPermission(PERMISSIONS.STOCK.VIEW),
  ownedStockDemandController.exportToBuy,
);

ownedStockDemandRoutes.get(
  '/projects/:projectId',
  checkPermission(PERMISSIONS.STOCK.VIEW),
  ownedStockDemandController.getProjectDemand,
);
