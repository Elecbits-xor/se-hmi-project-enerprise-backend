import type { Request, Response } from 'express';
import createError from 'http-errors';
import { getObjectBuffer } from '../../shared/s3.js';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createBomFileReader } from './stock.demand.bom-reader.js';
import { createStockDemandRepository } from './stock.demand.repository.js';
import { createStockDemandService } from './stock.demand.service.js';
import { createStockRepository } from './stock.repository.js';
import { createStockReservationRepository } from './stock.reservation.repository.js';
import type {
  ListReservationsQuery,
  MaterialReservationEventsQuery,
  ReleaseReservationInput,
  SetReservationInput,
} from './stock.reservation.schema.js';
import { createStockReservationService } from './stock.reservation.service.js';

/**
 * Composition root: the reservation service over the request-scoped DB, with the stock demand
 * service it asks what a project needs.
 */
const service = (req: Request) => {
  const stockRepo = createStockRepository(req.db);
  const repo = createStockReservationRepository(req.db);
  return createStockReservationService({
    db: req.db,
    repo,
    stockRepo,
    demand: createStockDemandService({
      demandRepo: createStockDemandRepository(req.db),
      stockRepo,
      reservationRepo: repo,
      rfq: createRfqService({ repo: createRfqRepository(req.db) }),
      readBomFile: createBomFileReader({ fetchObject: getObjectBuffer, log: req.log }),
    }),
    log: req.log,
  });
};

/** A uuid path parameter, checked before it reaches a query. */
const uuidParam = (req: Request, name: string): string => {
  const value = req.params[name];
  if (!isUuid(value)) throw createError(400, `Invalid ${name}`);
  return value;
};

const membershipOf = (req: Request) => {
  if (!req.membership) throw createError(403, 'No membership');
  return req.membership;
};

/**
 * HTTP layer for a vendor's reservations, mounted at /vendor/orgs/:orgId/stock/reservations. A
 * project here is one shared with the vendor as an RFQ, held against the vendor's own stock.
 */
export const stockReservationController = {
  /** Set one project's reservation of one item. */
  setForProject: async (req: Request, res: Response): Promise<void> => {
    const data: SetReservationInput = req.body;
    const reservation = await service(req).setReservation({
      scope: { kind: 'shared', vendorOrgId: membershipOf(req).orgId },
      projectId: uuidParam(req, 'projectId'),
      materialId: uuidParam(req, 'materialId'),
      input: data,
      membershipId: membershipOf(req).membershipId,
    });
    res.json({ reservation });
  },

  /** Every reservation the org holds, filtered. */
  list: async (req: Request, res: Response): Promise<void> => {
    const membership = membershipOf(req);
    const query = res.locals.query as ListReservationsQuery;
    const result = await service(req).list({
      orgId: membership.orgId,
      query,
      membershipId: membership.membershipId,
    });
    req.log.info(
      {
        orgId: membership.orgId,
        projectId: query.projectId,
        materialId: query.materialId,
        count: result.reservations.length,
        total: result.pagination.total,
      },
      'stock reservations listed',
    );
    res.json(result);
  },

  /** One item's reservation history across every project, for the part page. */
  listEventsForMaterial: async (req: Request, res: Response): Promise<void> => {
    const query = res.locals.query as MaterialReservationEventsQuery;
    res.json(
      await service(req).listEventsForMaterial({ orgId: membershipOf(req).orgId, query }),
    );
  },

  /** One reservation's history. */
  listEvents: async (req: Request, res: Response): Promise<void> => {
    const events = await service(req).listEvents({
      orgId: membershipOf(req).orgId,
      id: uuidParam(req, 'id'),
    });
    res.json({ events });
  },

  /** Give a reservation's stock back. */
  release: async (req: Request, res: Response): Promise<void> => {
    const membership = membershipOf(req);
    const data: ReleaseReservationInput = req.body;
    await service(req).release({
      orgId: membership.orgId,
      id: uuidParam(req, 'id'),
      note: data.note ?? null,
      membershipId: membership.membershipId,
    });
    res.status(204).end();
  },
};
