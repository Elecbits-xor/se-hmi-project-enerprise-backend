import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { stockDemandController } from './stock.demand.controller.js';
import { demandOverviewQuerySchema } from './stock.demand.schema.js';

/**
 * Stock demand routes (mounted at /vendor/orgs/:orgId/stock/demand).
 *   GET /                       every shared project's coverage, and the buy list across them
 *   GET /projects/:projectId    one project's requirement, line by line
 *   GET /projects/:projectId/to-buy.xlsx   that project's "to buy" lines as a spreadsheet
 *
 * A router of its own rather than more paths on `stockRoutes`, because that router is mounted on
 * both trees and this one is VENDOR-only: it is scoped by the RFQ share, which only the vendor
 * side has. Gated on RFQ view, because what it exposes beyond the caller's own stock is the
 * shared projects' requirements.
 */
export const stockDemandRoutes = Router({ mergeParams: true });

stockDemandRoutes.use(authenticate, loadMembership);

stockDemandRoutes.get(
  '/',
  checkPermission(PERMISSIONS.RFQ.VIEW),
  validateQuery(demandOverviewQuerySchema),
  stockDemandController.getOverview,
);

// Registered before `/projects/:projectId` for readability; the suffix keeps them distinct.
stockDemandRoutes.get(
  '/projects/:projectId/to-buy.xlsx',
  checkPermission(PERMISSIONS.RFQ.VIEW),
  stockDemandController.exportToBuy,
);

stockDemandRoutes.get(
  '/projects/:projectId',
  checkPermission(PERMISSIONS.RFQ.VIEW),
  stockDemandController.getProjectDemand,
);
