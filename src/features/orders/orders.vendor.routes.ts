import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { ordersController } from './orders.controller.js';
import {
  addShipmentEventSchema,
  attachShipmentDocumentSchema,
  cancelChallanSchema,
  createShipmentSchema,
  issueChallanSchema,
  listOrdersQuerySchema,
  shipmentLabelsQuerySchema,
  transitionShipmentSchema,
  updateShipmentSchema,
  updateShipmentTrackingSchema,
} from './orders.schema.js';

/**
 * Order routes for the VENDOR portal — mounted at /api/v1/vendor/orgs/:orgId/orders.
 * The mirror of orders.routes.ts, driving the same controller:
 *
 *   GET /            the orders this org must fulfil, with payment and fulfilment status (V1)
 *   GET /:orderId    one order: what is left to allocate per line, shipments, schedule  (V2)
 *   GET /:orderId/shipments/:shipmentId   one consignment in full                       (V5)
 *   POST /:orderId/shipments   draft the next consignment and allocate quantity          (V3)
 *   PATCH /:orderId/shipments/:shipmentId   edit one that has not left yet               (V6)
 *   POST /:orderId/shipments/:shipmentId/transition   ready/dispatch/deliver/return/cancel (D19)
 *   POST /:orderId/shipments/:shipmentId/events   record a tracking milestone by hand      (V10)
 *   PATCH /:orderId/shipments/:shipmentId/tracking   correct carrier, AWB, e-way bill, ETA  (V9)
 *   POST   /:orderId/shipments/:shipmentId/documents          attach an e-way bill / invoice (docs/40)
 *   DELETE /:orderId/shipments/:shipmentId/documents/:id      detach one
 *   POST   /:orderId/shipments/:shipmentId/challan            issue the delivery challan
 *   POST   /:orderId/shipments/:shipmentId/challan/render     draw one left without its PDF
 *   POST   /:orderId/shipments/:shipmentId/challan/cancel     void a numbered challan
 *
 * Its own file rather than the customer router mounted twice, matching documents and org-invites:
 * the tree a router is mounted under is what decides the side it acts on, so the file that
 * declares the mount is where that fact belongs.
 *
 * **Why mounting orders on the vendor tree is safe**, given docs/14 D6's warning that org-scoped
 * tables must not be copied wholesale onto this tree: `orders` carries no `portal_type`, and does
 * not need one. Every read is bounded by one of the order's two PARTIES — the customer tree scopes
 * on `org_id` (the buyer), this tree on `seller_org_id`. A two-faced org therefore sees its
 * purchases on one tree and its sales on the other, and the same row can never appear on both.
 * That is a different mechanism from `documents`, which separates the faces with a column, and it
 * is why this is a mount rather than a leak.
 *
 * The side is resolved from the caller's membership, not from this mount (see the controller), so
 * mounting this file on the wrong tree would fail closed rather than silently scope to the wrong
 * party.
 */
export const vendorOrdersRoutes = Router({ mergeParams: true });

vendorOrdersRoutes.use(authenticate, loadMembership);

vendorOrdersRoutes.get(
  '/',
  checkPermission(PERMISSIONS.ORDER.VIEW),
  validateQuery(listOrdersQuerySchema),
  ordersController.listOrders,
);
// The same document the customer reads, differing only in `allowedActions` — the screen a vendor
// plans a consignment from, since `remainingQty` per line is what V3 may still allocate.
vendorOrdersRoutes.get(
  '/:orderId',
  checkPermission(PERMISSIONS.ORDER.VIEW),
  ordersController.getOrder,
);
// The same consignment document the customer reads (C5), with the vendor's own allowedActions.
vendorOrdersRoutes.get(
  '/:orderId/shipments/:shipmentId',
  checkPermission(PERMISSIONS.SHIPMENT.VIEW),
  ordersController.getShipment,
);
// The first WRITE on this tree, and the only one the customer has no mirror of. Nested under the
// order because a consignment exists only against one: `:orderId` is what the allocation is
// checked against, not decoration.
vendorOrdersRoutes.post(
  '/:orderId/shipments',
  checkPermission(PERMISSIONS.SHIPMENT.CREATE),
  validateBody(createShipmentSchema),
  ordersController.createShipment,
);
// A draft is a working document, so it is edited rather than cancelled and recreated — which
// would burn a shipment number and leave the customer looking at a cancelled consignment.
vendorOrdersRoutes.patch(
  '/:orderId/shipments/:shipmentId',
  checkPermission(PERMISSIONS.SHIPMENT.UPDATE),
  validateBody(updateShipmentSchema),
  ordersController.updateShipment,
);
// ONE path for the five lifecycle moves (D19), not five. The response already names the actions in
// `allowedActions`, so the client posts a name back rather than mapping names to URLs — which is
// the state machine leaking out of the server.
vendorOrdersRoutes.post(
  '/:orderId/shipments/:shipmentId/transition',
  checkPermission(PERMISSIONS.SHIPMENT.TRANSITION),
  validateBody(transitionShipmentSchema),
  ordersController.transitionShipment,
);
// Its own path, not a sixth `action`: a milestone does not move the lifecycle, and the transition
// endpoint's contract is that every action does. With no carrier feed, this is how the customer
// learns where the goods are between dispatch and delivery.
vendorOrdersRoutes.post(
  '/:orderId/shipments/:shipmentId/events',
  checkPermission(PERMISSIONS.SHIPMENT.UPDATE),
  validateBody(addShipmentEventSchema),
  ordersController.addShipmentEvent,
);
// Not the PATCH above: that edits what is in the box and closes at dispatch, this corrects how it
// is carried and opens at dispatch. Two windows, two endpoints, one button each.
vendorOrdersRoutes.patch(
  '/:orderId/shipments/:shipmentId/tracking',
  checkPermission(PERMISSIONS.SHIPMENT.UPDATE),
  validateBody(updateShipmentTrackingSchema),
  ordersController.updateShipmentTracking,
);

/*
 * The consignment's paperwork (docs/40).
 *
 * Under SHIPMENT.UPDATE rather than a permission of their own: attaching the e-way bill is the
 * same job, done by the same person, as typing its number into the dispatch form — and that
 * already sits here. A separate key would have to be seeded onto every existing role before
 * anyone could file a document.
 */
vendorOrdersRoutes.post(
  '/:orderId/shipments/:shipmentId/documents',
  checkPermission(PERMISSIONS.SHIPMENT.UPDATE),
  validateBody(attachShipmentDocumentSchema),
  ordersController.attachShipmentDocument,
);
vendorOrdersRoutes.delete(
  '/:orderId/shipments/:shipmentId/documents/:documentRowId',
  checkPermission(PERMISSIONS.SHIPMENT.UPDATE),
  ordersController.removeShipmentDocument,
);

/*
 * The one document we ISSUE. Three paths rather than one with an `action`, because they are three
 * different events: a number is allocated once (and its PDF drawn by the server), a challan left
 * without its PDF is drawn again on request, and a void is a decision somebody has to explain. The
 * transition endpoint's shape would hide all three behind one name.
 */
vendorOrdersRoutes.post(
  '/:orderId/shipments/:shipmentId/challan',
  checkPermission(PERMISSIONS.SHIPMENT.UPDATE),
  validateBody(issueChallanSchema),
  ordersController.issueChallan,
);
vendorOrdersRoutes.post(
  '/:orderId/shipments/:shipmentId/challan/render',
  checkPermission(PERMISSIONS.SHIPMENT.UPDATE),
  ordersController.renderChallanDocument,
);
/*
 * The carton stickers (docs/46). SHIPMENT.READ rather than UPDATE: printing a label reads the
 * consignment and writes nothing a person decided — the same judgement the GRN labels are served
 * under, where a warehouse operator who may see a receipt may print its stickers.
 */
vendorOrdersRoutes.get(
  '/:orderId/shipments/:shipmentId/labels',
  checkPermission(PERMISSIONS.SHIPMENT.VIEW),
  validateQuery(shipmentLabelsQuerySchema),
  ordersController.shipmentLabels,
);

vendorOrdersRoutes.post(
  '/:orderId/shipments/:shipmentId/challan/cancel',
  checkPermission(PERMISSIONS.SHIPMENT.UPDATE),
  validateBody(cancelChallanSchema),
  ordersController.cancelChallan,
);
