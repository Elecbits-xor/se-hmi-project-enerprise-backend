import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createOrdersRepository } from './orders.repository.js';
import type { ListOrdersQuery } from './orders.schema.js';
import { createOrdersService } from './orders.service.js';

/**
 * HTTP layer for the customer's order reads (org-scoped, authenticated). The route chain has
 * authenticated the caller and loaded their membership; here we read the resolved context and
 * delegate. This is the composition root: it wires the service with a repo bound to the
 * request's db handle.
 */
const ordersService = (req: Request) =>
  createOrdersService({ repo: createOrdersRepository(req.db) });

export const ordersController = {
  /** A page of this org's orders, filtered by the three status axes, project, vendor or number. */
  listOrders: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    // Parsed, coerced and defaulted by validateQuery — see the route.
    const query: ListOrdersQuery = res.locals.query;

    res.json(await ordersService(req).listOrders(req.membership.orgId, query));
  },

  /** One order: per-line delivered / accepted quantity, its shipments and its installments. */
  getOrder: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    // A malformed id is a bad request, not a missing order — 400, not 404.
    const { orderId } = req.params;
    if (!isUuid(orderId)) throw createError(400, 'Invalid order id');

    res.json(await ordersService(req).getOrder(req.membership.orgId, orderId));
  },

  /** One consignment of one order: what is in the box, where it has been, and what may be done. */
  getShipment: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { orderId, shipmentId } = req.params;
    if (!isUuid(orderId)) throw createError(400, 'Invalid order id');
    if (!isUuid(shipmentId)) throw createError(400, 'Invalid shipment id');

    res.json(
      await ordersService(req).getShipment(req.membership.orgId, orderId, shipmentId),
    );
  },
};
