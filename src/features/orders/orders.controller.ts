import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import {
  challanEvents,
  shipmentEvents,
} from '../notifications/emitters/logistics.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createOrdersRepository, type OrderScope } from './orders.repository.js';
import type {
  AddShipmentEventInput,
  AttachShipmentDocumentInput,
  CancelChallanInput,
  CreateShipmentInput,
  IssueChallanInput,
  ListOrdersQuery,
  ShipmentLabelsQuery,
  TransitionShipmentInput,
  UpdateShipmentInput,
  UpdateShipmentTrackingInput,
} from './orders.schema.js';
import { createDocumentKindRepository } from '../document-kind/document-kind.repository.js';
import { toChallanDto } from './orders.dto.js';
import { createShipmentDocumentRepository } from './orders.documents.repository.js';
import { createShipmentDocumentService } from './orders.documents.service.js';
import { createPackagingRepository } from '../packaging/packaging.repository.js';
import { createOrdersService } from './orders.service.js';
import { createOrdersShipmentRepository } from './orders.shipment.repository.js';

/**
 * HTTP layer for the order reads, on BOTH portals (org-scoped, authenticated). The route chain has
 * authenticated the caller and loaded their membership; here we read the resolved context and
 * delegate. This is the composition root: it wires the service with a repo bound to the request's
 * db handle.
 *
 * One controller for two trees, as `documents` does — the tree decides which side of the order the
 * caller is on, and the handlers never branch on it themselves.
 */
const ordersService = (req: Request) =>
  createOrdersService({
    repo: createOrdersRepository(req.db),
    shipmentRepo: createOrdersShipmentRepository(req.db),
    packagingRepo: createPackagingRepository(req.db),
    documentsService: documentsService(req),
  });

/**
 * Which side the caller is on, taken from the membership the auth chain resolved — NOT from which
 * router happened to match.
 *
 * A membership belongs to one face of one org, so this is the caller's real identity rather than a
 * property of the URL. Deriving it from the mount would mean a router mounted on the wrong tree
 * silently scoped orders to the wrong party; deriving it here makes that impossible, and a
 * platform membership reaching these routes is refused rather than guessed at.
 */
/*
 * The paperwork service. Its own composition root because it is a vendor-only plane: everything
 * here is written by the org that SELLS, and the customer only ever reads the list through the
 * consignment detail.
 */
const documentsService = (req: Request) =>
  createShipmentDocumentService({
    repo: createShipmentDocumentRepository(req.db),
    shipments: createOrdersRepository(req.db),
    db: req.db,
    documentKinds: createDocumentKindRepository(req.db),
    log: req.log,
  });

/** The two services as this controller's own shipment and challan calls use them: those
 *  announce themselves. The raw ones stay silent where other calls use them internally. */
const announcingOrdersService = (req: Request) =>
  withNotifications(ordersService(req), shipmentEvents);
const announcingDocumentsService = (req: Request) =>
  withNotifications(documentsService(req), challanEvents);

/** The seller org, refused for anyone whose membership is not a vendor one. */
const sellerOrgOf = (req: Request): { orgId: string; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  if (req.membership.portalType !== 'vendor') {
    throw createError(403, 'Consignment paperwork is issued from the vendor portal');
  }
  return { orgId: req.membership.orgId, membershipId: req.membership.membershipId };
};

const orderIdOf = (req: Request): string => {
  const { orderId } = req.params;
  if (!isUuid(orderId)) throw createError(400, 'Invalid order id');
  return orderId;
};

const shipmentIdOf = (req: Request): string => {
  const { shipmentId } = req.params;
  if (!isUuid(shipmentId)) throw createError(400, 'Invalid shipment id');
  return shipmentId;
};

const scopeOf = (req: Request): OrderScope => {
  if (!req.membership) throw createError(403, 'No organization membership');
  const { portalType, orgId } = req.membership;
  // A face decides a side: the customer tree reads what the org bought, the vendor tree what it
  // sold.
  if (portalType === 'customer') return { side: 'buyer', orgId };
  if (portalType === 'vendor') return { side: 'seller', orgId };
  throw createError(403, 'Orders are read from the customer or vendor portal');
};

export const ordersController = {
  /**
   * A page of this org's orders — the ones it placed on the customer tree (C1), the ones it must
   * fulfil on the vendor tree (V1). One handler: the same document, read from whichever end the
   * caller's membership puts them on.
   */
  listOrders: async (req: Request, res: Response): Promise<void> => {
    const scope = scopeOf(req);

    // Parsed, coerced and defaulted by validateQuery — see the route.
    const query: ListOrdersQuery = res.locals.query;

    res.json(await ordersService(req).listOrders(scope, query));
  },

  /** One order: per-line delivered / accepted quantity, its shipments and its installments. */
  getOrder: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    // A malformed id is a bad request, not a missing order — 400, not 404.
    const { orderId } = req.params;
    if (!isUuid(orderId)) throw createError(400, 'Invalid order id');

    res.json(await ordersService(req).getOrder(scopeOf(req), orderId));
  },

  /** One consignment of one order: what is in the box, where it has been, and what may be done. */
  getShipment: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { orderId, shipmentId } = req.params;
    if (!isUuid(orderId)) throw createError(400, 'Invalid order id');
    if (!isUuid(shipmentId)) throw createError(400, 'Invalid shipment id');

    res.json(await ordersService(req).getShipment(scopeOf(req), orderId, shipmentId));
  },

  /** Draft the next consignment against an order and allocate its quantity (docs/29 V3). */
  createShipment: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { orderId } = req.params;
    if (!isUuid(orderId)) throw createError(400, 'Invalid order id');

    // Parsed and bounded by validateBody — see the route.
    const data: CreateShipmentInput = req.body;

    const shipment = await ordersService(req).createShipment(
      { scope: scopeOf(req), membershipId: req.membership.membershipId },
      orderId,
      data,
    );

    req.log.info(
      {
        orgId: req.membership.orgId,
        orderId,
        shipmentId: shipment.id,
        shipmentNumber: shipment.shipmentNumber,
        lines: shipment.items.length,
      },
      'shipment drafted',
    );
    res.status(201).json(shipment);
  },

  /** Edit a consignment that has not left yet — contents, addresses, packing list (docs/29 V6). */
  updateShipment: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { orderId, shipmentId } = req.params;
    if (!isUuid(orderId)) throw createError(400, 'Invalid order id');
    if (!isUuid(shipmentId)) throw createError(400, 'Invalid shipment id');

    const data: UpdateShipmentInput = req.body;

    const shipment = await ordersService(req).updateShipment(
      { scope: scopeOf(req), membershipId: req.membership.membershipId },
      orderId,
      shipmentId,
      data,
    );

    req.log.info(
      {
        orgId: req.membership.orgId,
        orderId,
        shipmentId,
        shipmentNumber: shipment.shipmentNumber,
        reallocated: data.items !== undefined,
      },
      'shipment updated',
    );
    res.json(shipment);
  },

  /** Move a consignment along its lifecycle — ready, dispatch, deliver, return, cancel (D19). */
  /** Attach a paper someone else issued: an e-way bill, a tax invoice, a challan cut elsewhere. */
  attachShipmentDocument: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = sellerOrgOf(req);
    const shipmentId = shipmentIdOf(req);
    const data: AttachShipmentDocumentInput = req.body;

    const documents = await documentsService(req).attachDocument(
      orgId,
      shipmentId,
      data,
      membershipId,
    );
    res.status(201).json({ documents });
  },

  /** Detach an uploaded paper. A generated challan is cancelled, never removed. */
  removeShipmentDocument: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = sellerOrgOf(req);
    const shipmentId = shipmentIdOf(req);
    const { documentRowId } = req.params;
    if (!isUuid(documentRowId)) throw createError(400, 'Invalid document id');

    const documents = await documentsService(req).removeDocument(
      orgId,
      shipmentId,
      documentRowId,
    );
    res.json({ documents });
  },

  /**
   * Issue the delivery challan: the server allocates the number, freezes the date and renders the
   * PDF.
   */
  issueChallan: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = sellerOrgOf(req);
    const orderId = orderIdOf(req);
    const shipmentId = shipmentIdOf(req);
    const data: IssueChallanInput = req.body;

    const challan = await announcingDocumentsService(req).issueChallan(
      orgId,
      orderId,
      shipmentId,
      data,
      membershipId,
    );
    res.status(201).json({ challan: toChallanDto(challan) });
  },

  /** Draw a numbered challan that was left without its PDF. */
  renderChallanDocument: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = sellerOrgOf(req);
    const orderId = orderIdOf(req);
    const shipmentId = shipmentIdOf(req);

    const challan = await documentsService(req).renderChallanDocument(
      orgId,
      orderId,
      shipmentId,
      membershipId,
    );
    res.json({ challan: toChallanDto(challan) });
  },

  /**
   * The consignment's shipping labels as a PDF: one sticker-sized page per box.
   *
   * A GET, because printing a label changes nothing about the consignment — the render is stored
   * and reused, and the row it is filed under is the same one the `ready` trigger already wrote.
   */
  shipmentLabels: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = sellerOrgOf(req);
    const orderId = orderIdOf(req);
    const shipmentId = shipmentIdOf(req);
    const query: ShipmentLabelsQuery = res.locals.query;

    const result = await documentsService(req).getShippingLabels(
      orgId,
      orderId,
      shipmentId,
      query,
      membershipId,
    );
    req.log?.info(
      { shipmentId, regenerated: result.regenerated },
      'shipping labels served',
    );
    res.json(result);
  },

  /** Void a numbered challan. The number is never reused. */
  cancelChallan: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = sellerOrgOf(req);
    const shipmentId = shipmentIdOf(req);
    const data: CancelChallanInput = req.body;

    const challan = await announcingDocumentsService(req).cancelChallan(
      orgId,
      shipmentId,
      data,
      membershipId,
    );
    res.json({ challan: toChallanDto(challan) });
  },

  transitionShipment: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { orderId, shipmentId } = req.params;
    if (!isUuid(orderId)) throw createError(400, 'Invalid order id');
    if (!isUuid(shipmentId)) throw createError(400, 'Invalid shipment id');

    const data: TransitionShipmentInput = req.body;

    const shipment = await announcingOrdersService(req).transitionShipment(
      { scope: scopeOf(req), membershipId: req.membership.membershipId },
      orderId,
      shipmentId,
      data,
    );

    req.log.info(
      {
        orgId: req.membership.orgId,
        orderId,
        shipmentId,
        shipmentNumber: shipment.shipmentNumber,
        action: data.action,
        status: shipment.status,
      },
      'shipment transitioned',
    );
    res.json(shipment);
  },

  /** Record a tracking milestone by hand — in transit, out for delivery, a note (docs/29 V10). */
  addShipmentEvent: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { orderId, shipmentId } = req.params;
    if (!isUuid(orderId)) throw createError(400, 'Invalid order id');
    if (!isUuid(shipmentId)) throw createError(400, 'Invalid shipment id');

    const data: AddShipmentEventInput = req.body;

    const shipment = await announcingOrdersService(req).addShipmentEvent(
      { scope: scopeOf(req), membershipId: req.membership.membershipId },
      orderId,
      shipmentId,
      data,
    );

    req.log.info(
      {
        orgId: req.membership.orgId,
        orderId,
        shipmentId,
        shipmentNumber: shipment.shipmentNumber,
        code: data.code,
        trackingStatus: shipment.trackingStatus,
      },
      'shipment event added',
    );
    res.status(201).json(shipment);
  },

  /** Correct a dispatched consignment's carrier, AWB, e-way bill or ETA (docs/29 V9). */
  updateShipmentTracking: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { orderId, shipmentId } = req.params;
    if (!isUuid(orderId)) throw createError(400, 'Invalid order id');
    if (!isUuid(shipmentId)) throw createError(400, 'Invalid shipment id');

    const data: UpdateShipmentTrackingInput = req.body;

    const shipment = await ordersService(req).updateShipmentTracking(
      { scope: scopeOf(req), membershipId: req.membership.membershipId },
      orderId,
      shipmentId,
      data,
    );

    req.log.info(
      {
        orgId: req.membership.orgId,
        orderId,
        shipmentId,
        shipmentNumber: shipment.shipmentNumber,
        fields: Object.keys(data),
      },
      'shipment tracking updated',
    );
    res.json(shipment);
  },
};
