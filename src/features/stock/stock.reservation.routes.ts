import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { stockReservationController } from './stock.reservation.controller.js';
import {
  listReservationsQuerySchema,
  materialReservationEventsQuerySchema,
  releaseReservationSchema,
  setReservationSchema,
} from './stock.reservation.schema.js';

/**
 * Stock reservation routes (mounted at /vendor/orgs/:orgId/stock/reservations).
 *
 *   GET  /                                          the org's reservations, filtered
 *   GET  /events?materialId=                        one item's history, every project
 *   GET  /:id/events                                one reservation's history
 *   POST /:id/release                               give its stock back
 *   PUT  /projects/:projectId/materials/:materialId set how much of an item a project holds;
 *                                                   0 releases
 *
 * Vendor-only, like stock demand: the PUT reaches a project through the RFQ share. Reading needs
 * stock view; changing what is held needs `stock:reserve`.
 */
export const stockReservationRoutes = Router({ mergeParams: true });
stockReservationRoutes.use(authenticate, loadMembership);

stockReservationRoutes.get(
  '/',
  checkPermission(PERMISSIONS.STOCK.VIEW),
  validateQuery(listReservationsQuerySchema),
  stockReservationController.list,
);
stockReservationRoutes.get(
  '/events',
  checkPermission(PERMISSIONS.STOCK.VIEW),
  validateQuery(materialReservationEventsQuerySchema),
  stockReservationController.listEventsForMaterial,
);
stockReservationRoutes.get(
  '/:id/events',
  checkPermission(PERMISSIONS.STOCK.VIEW),
  stockReservationController.listEvents,
);
stockReservationRoutes.post(
  '/:id/release',
  checkPermission(PERMISSIONS.STOCK.RESERVE),
  validateBody(releaseReservationSchema),
  stockReservationController.release,
);
stockReservationRoutes.put(
  '/projects/:projectId/materials/:materialId',
  checkPermission(PERMISSIONS.STOCK.RESERVE),
  validateBody(setReservationSchema),
  stockReservationController.setForProject,
);
