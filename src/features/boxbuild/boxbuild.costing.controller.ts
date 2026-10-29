import type { Request, Response } from 'express';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createFxRepository, createFxService } from '../fx/index.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createBoxBuildCostingRepository } from './boxbuild.costing.repository.js';
import type {
  CheckCostingSheetInput,
  ClientQuotePreviewQuery,
  CreateCostingSheetInput,
  ReopenCostingSheetInput,
  SendClientQuoteInput,
  UpdateCostingSheetInput,
} from './boxbuild.costing.schema.js';
import {
  createBoxBuildCostingService,
  type CostingActor,
} from './boxbuild.costing.service.js';
import { createBoxBuildProductionRepository } from './boxbuild.production.repository.js';
import { createBoxBuildPhaseReader } from './boxbuild.production.service.js';
import { createBoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import { createBoxBuildQuotesService } from './boxbuild.quotes.service.js';
import { createBoxBuildReviewsRepository } from './boxbuild.reviews.repository.js';

/**
 * Composition root: the costing service with request-scoped repositories, the RFQ gate, the FX
 * rate the checks compare against, and — for "Send to client" — a way to build the existing quote
 * service on the send's own transaction, wired exactly as the quotes controller wires it.
 */
const service = (req: Request) =>
  createBoxBuildCostingService({
    db: req.db,
    repo: createBoxBuildCostingRepository(req.db),
    quotes: createBoxBuildQuotesRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
    fx: createFxService({ repo: createFxRepository(req.db) }),
    quotesOn: (db: DbClient) =>
      createBoxBuildQuotesService({
        repo: createBoxBuildQuotesRepository(db),
        reviews: createBoxBuildReviewsRepository(db),
        rfq: createRfqService({ repo: createRfqRepository(db) }),
        phases: createBoxBuildPhaseReader(createBoxBuildProductionRepository(db)),
        log: req.log,
      }),
    log: req.log,
  });

/** The caller and the project from the path. The org is the caller's own vendor org — the
 *  customer org is derived from the project through the RFQ share, never taken from the request. */
const actorOf = (req: Request): CostingActor => {
  if (!req.membership) throw createError(403, 'No vendor membership');
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return {
    vendorOrgId: req.membership.orgId,
    projectId,
    membershipId: req.membership.membershipId,
    role: req.membership.role,
    userName: req.membership.userName,
  };
};

const sheetIdOf = (req: Request): string => {
  const { sheetId } = req.params;
  if (!isUuid(sheetId)) throw createError(400, 'Invalid sheet id');
  return sheetId;
};

/**
 * HTTP layer for box build costing sheets, mounted at /vendor/orgs/:orgId/boxbuild. Reads the
 * validated body or query, calls the service, shapes the response — nothing else.
 */
export const boxbuildCostingController = {
  listSheets: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).listSheets(actorOf(req)));
  },

  createSheet: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const data: CreateCostingSheetInput = req.body;
    res.status(201).json(await service(req).createSheet(actor, data));
  },

  getSheet: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getSheet(actorOf(req), sheetIdOf(req)));
  },

  saveSheet: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const data: UpdateCostingSheetInput = req.body;
    res.json(await service(req).saveSheet(actor, sheetIdOf(req), data));
  },

  submitSheet: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).submitSheet(actorOf(req), sheetIdOf(req)));
  },

  runChecks: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).runChecks(actorOf(req), sheetIdOf(req)));
  },

  checkSheet: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const data: CheckCostingSheetInput = req.body;
    res.json(await service(req).checkSheet(actor, sheetIdOf(req), data));
  },

  reopenSheet: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const data: ReopenCostingSheetInput = req.body;
    res.json(await service(req).reopenSheet(actor, sheetIdOf(req), data));
  },

  deleteSheet: async (req: Request, res: Response): Promise<void> => {
    await service(req).deleteSheet(actorOf(req), sheetIdOf(req));
    res.status(204).end();
  },

  previewClientQuote: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const query: ClientQuotePreviewQuery = res.locals.query;
    res.json(await service(req).previewClientQuote(actor, query));
  },

  /** Owners only — enforced on the route, as forwarding a quote by hand is. */
  sendClientQuote: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const data: SendClientQuoteInput = req.body;
    res.json(await service(req).sendClientQuote(actor, data));
  },
};
