import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createPoPiRepository } from '../po-pi/po-pi.repository.js';
import { createProjectCopyRepository } from '../project-copy/project-copy.repository.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createBoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import { createBoxBuildTraceabilityRepository } from './boxbuild.traceability.repository.js';
import {
  imeiParamSchema,
  type SaveClosureInput,
  type SaveTraceCartonsInput,
  type SaveTraceSetupInput,
  type SaveTraceUnitsInput,
  type TraceUnitQuery,
} from './boxbuild.traceability.schema.js';
import {
  createBoxBuildTraceabilityService,
  type TraceActor,
  type TraceReader,
} from './boxbuild.traceability.service.js';

/** Composition root: the traceability service with request-scoped repositories. */
const service = (req: Request) =>
  createBoxBuildTraceabilityService({
    db: req.db,
    repo: createBoxBuildTraceabilityRepository(req.db),
    projects: createBoxBuildQuotesRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
    poPi: createPoPiRepository(req.db),
    elecbits: createProjectCopyRepository(req.db),
    log: req.log,
  });

const projectIdOf = (req: Request): string => {
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return projectId;
};

const imeiOf = (req: Request): string => {
  const parsed = imeiParamSchema.safeParse(req.params.imei);
  if (!parsed.success) throw createError(400, 'Invalid IMEI; expected 15 digits');
  return parsed.data;
};

const actorOf = (req: Request): TraceActor => {
  if (!req.membership) throw createError(403, 'No vendor membership');
  return {
    vendorOrgId: req.membership.orgId,
    projectId: projectIdOf(req),
    membershipId: req.membership.membershipId,
  };
};

const readerOf = (req: Request): TraceReader => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return { customerOrgId: req.membership.orgId, projectId: projectIdOf(req) };
};

/**
 * HTTP layer for box build traceability and the project closure: the vendor's writes and reads,
 * mounted at /vendor/orgs/:orgId/boxbuild, and the customer's reads, mounted at
 * /customer/orgs/:orgId/boxbuild. loadMembership resolved the org from the path on both.
 */
export const boxbuildTraceabilityController = {
  saveSetup: async (req: Request, res: Response): Promise<void> => {
    const data: SaveTraceSetupInput = req.body;
    res.json(await service(req).saveSetup(actorOf(req), data));
  },

  saveCartons: async (req: Request, res: Response): Promise<void> => {
    const data: SaveTraceCartonsInput = req.body;
    res.json(await service(req).saveCartons(actorOf(req), data));
  },

  saveUnits: async (req: Request, res: Response): Promise<void> => {
    const data: SaveTraceUnitsInput = req.body;
    res.json(await service(req).saveUnits(actorOf(req), data));
  },

  saveClosure: async (req: Request, res: Response): Promise<void> => {
    const data: SaveClosureInput = req.body;
    res.json({ closure: await service(req).saveClosure(actorOf(req), data) });
  },

  withdrawClosure: async (req: Request, res: Response): Promise<void> => {
    await service(req).withdrawClosure(actorOf(req));
    res.status(204).end();
  },

  vendorSummary: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).summaryForVendor(actorOf(req)));
  },

  vendorUnits: async (req: Request, res: Response): Promise<void> => {
    const query: TraceUnitQuery = res.locals.query;
    res.json(await service(req).listUnitsForVendor(actorOf(req), query));
  },

  vendorUnit: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getUnitForVendor(actorOf(req), imeiOf(req)));
  },

  customerSummary: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).summaryForCustomer(readerOf(req)));
  },

  customerUnits: async (req: Request, res: Response): Promise<void> => {
    const query: TraceUnitQuery = res.locals.query;
    res.json(await service(req).listUnitsForCustomer(readerOf(req), query));
  },

  customerUnit: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getUnitForCustomer(readerOf(req), imeiOf(req)));
  },
};
