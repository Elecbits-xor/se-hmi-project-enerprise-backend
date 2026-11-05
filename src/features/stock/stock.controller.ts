import createError from 'http-errors';
import type { Request, Response } from 'express';
import { stockEvents } from '../notifications/emitters/inventory.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createStockRepository } from './stock.repository.js';
import { createStockService } from './stock.service.js';
import type {
  AddStockInput,
  AdjustStockInput,
  ListMovementsQuery,
  ListPendingPutawayQuery,
  ListPositionsQuery,
  PutawayInput,
} from './stock.schema.js';

/** Composition root: the stock service needs the request-scoped client for its transactions. */
const baseService = (req: Request) =>
  createStockService({
    repo: createStockRepository(req.db),
    db: req.db,
    log: req.log,
  });

/** Announcing, from the caller's own face; a request with no membership announces nothing. */
const service = (req: Request) =>
  withNotifications(
    baseService(req),
    req.membership ? stockEvents(req.membership.portalType) : {},
  );

/** The org and actor resolved server-side from the caller's membership, never from the path. */
const context = (req: Request): { orgId: string; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return {
    orgId: req.membership.orgId,
    membershipId: req.membership.membershipId,
  };
};

/**
 * HTTP layer for stock. The route chain has already authenticated the caller, loaded their
 * membership and validated the body or query, so these read the resolved context and delegate.
 */
export const stockController = {
  listPendingPutaway: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    // `validateQuery` stashes the parsed value on res.locals and never writes it back to
    // req.query — reading req.query directly would hand the service raw strings.
    const query = res.locals.query as ListPendingPutawayQuery;

    res.json(await service(req).listPendingPutaway(orgId, query));
  },

  listMovements: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query = res.locals.query as ListMovementsQuery;
    res.json(await service(req).listMovements(orgId, query));
  },

  listPositions: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query = res.locals.query as ListPositionsQuery;

    res.json(await service(req).listPositions(orgId, query));
  },

  putaway: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const data: PutawayInput = req.body;

    const result = await service(req).putaway(orgId, data, membershipId);

    req.log.info(
      {
        orgId,
        materialId: data.materialId,
        fromBinId: data.fromBinId,
        placements: data.placements.length,
        transactionId: result.transactionId,
        posted: result.posted,
      },
      'stock put away',
    );

    res.json(result);
  },

  adjust: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const data: AdjustStockInput = req.body;

    res.json(await service(req).adjust(orgId, data, membershipId));
  },

  addStock: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const data: AddStockInput = req.body;

    res.json(await service(req).addStock(orgId, data, membershipId));
  },
};
