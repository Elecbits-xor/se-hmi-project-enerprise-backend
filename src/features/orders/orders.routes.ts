import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { ordersController } from './orders.controller.js';
import { listOrdersQuerySchema } from './orders.schema.js';

/**
 * Order routes for the CUSTOMER tree (mounted at /api/v1/customer/orgs/:orgId/orders).
 *
 *   GET /            this org's orders, with payment and fulfilment status  (docs/29 C1)
 *   GET /:orderId    one order's fulfilment detail — lines, shipments, schedule  (docs/29 C2)
 *   GET /:orderId/shipments/:shipmentId   one consignment in full                (docs/29 C5)
 *
 * Open to any member of the org, matching every other read on this tree. The order belongs to
 * the org, not to the person who checked out, so a per-member restriction would only stop
 * colleagues seeing what the company bought.
 *
 * Deliberately separate from `/payments`, which owns the money plane (checkout, installments,
 * receipts). This is the goods plane: the same orders, read for where they stand rather than
 * for what is owed.
 */
export const ordersRoutes = Router({ mergeParams: true });

ordersRoutes.use(authenticate, loadMembership);

ordersRoutes.get(
  '/',
  checkPermission(PERMISSIONS.ORDER.VIEW),
  validateQuery(listOrdersQuerySchema),
  ordersController.listOrders,
);
// No validateQuery: the detail takes no query parameters. The id is checked in the controller,
// the way every other path param in this codebase is.
ordersRoutes.get(
  '/:orderId',
  checkPermission(PERMISSIONS.ORDER.VIEW),
  ordersController.getOrder,
);
// Nested under the order, because that is how a customer reaches it: orders → one order → its
// shipments → one shipment. There is no flat /shipments list, so a consignment is never looked up
// without the order that owns it — and `:orderId` scopes the lookup rather than decorating it.
ordersRoutes.get(
  '/:orderId/shipments/:shipmentId',
  checkPermission(PERMISSIONS.SHIPMENT.VIEW),
  ordersController.getShipment,
);
