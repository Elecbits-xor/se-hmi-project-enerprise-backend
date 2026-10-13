import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { stockController } from './stock.controller.js';
import {
  addStockSchema,
  adjustStockSchema,
  listMovementsQuerySchema,
  listPendingPutawayQuerySchema,
  listPositionsQuerySchema,
  putawaySchema,
} from './stock.schema.js';

/**
 * Stock routes (mounted at /{portal}/orgs/:orgId/stock).
 *
 *   GET  /putaway/pending   what is waiting in a receiving bin
 *   POST /putaway           move it onto a shelf
 *   POST /adjust            correct one position to a physical count
 *   POST /add               put stock of an existing part on a bin by hand
 *   GET  /positions         where everything is, filtered
 *   GET  /movements         the ledger for one part
 *
 * Mounted on BOTH trees for the same reason inventory is: what a company physically holds is one
 * fact whichever face is looking at it, and nothing below reads `req.portalType`.
 *
 * THERE IS NO DELETE, and there never will be. A position is emptied by a movement, never
 * removed — a zeroed row keeps the date it was first received, which is what ageing is measured
 * from, and a ledger that can lose rows is not evidence.
 *
 * Put-away is gated separately from adjusting. Moving material between bins is an operator's
 * job; changing how much of it there is has no vendor, invoice or inspection behind it and is
 * granted deliberately — which is why `stock:adjust` is absent from standard access.
 *
 * Protected: a valid access token and membership of the org in the path. `mergeParams` so
 * `:orgId` from the parent mount reaches loadMembership.
 */
export const stockRoutes = Router({ mergeParams: true });

stockRoutes.use(authenticate, loadMembership);

stockRoutes.get(
  '/putaway/pending',
  checkPermission(PERMISSIONS.STOCK.VIEW),
  validateQuery(listPendingPutawayQuerySchema),
  stockController.listPendingPutaway,
);

stockRoutes.post(
  '/putaway',
  checkPermission(PERMISSIONS.STOCK.PUTAWAY),
  validateBody(putawaySchema),
  stockController.putaway,
);

stockRoutes.post(
  '/adjust',
  checkPermission(PERMISSIONS.STOCK.ADJUST),
  validateBody(adjustStockSchema),
  stockController.adjust,
);

stockRoutes.post(
  '/add',
  checkPermission(PERMISSIONS.STOCK.ADJUST),
  validateBody(addStockSchema),
  stockController.addStock,
);

stockRoutes.get(
  '/movements',
  checkPermission(PERMISSIONS.STOCK.VIEW),
  validateQuery(listMovementsQuerySchema),
  stockController.listMovements,
);

stockRoutes.get(
  '/positions',
  checkPermission(PERMISSIONS.STOCK.VIEW),
  validateQuery(listPositionsQuerySchema),
  stockController.listPositions,
);
