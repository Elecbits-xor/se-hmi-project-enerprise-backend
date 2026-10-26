import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { presignGetUrl } from '../../shared/s3.js';
import { boxbuildProductionEvents } from '../notifications/emitters/boxbuild.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createOrderRepository } from '../payments/payment.order.repository.js';
import { createPoPiRepository } from '../po-pi/po-pi.repository.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createBoxBuildProductionRepository } from './boxbuild.production.repository.js';
import type {
  AttachMediaInput,
  RecordRunInput,
  RegisterUnitsInput,
  StageNoteInput,
  StageStatusInput,
  UpdateProductionInput,
  UpdateReworkInput,
} from './boxbuild.production.schema.js';
import {
  createBoxBuildProductionService,
  type VendorProductionCtx,
} from './boxbuild.production.service.js';
import { createBoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import { createBoxBuildRepository } from './boxbuild.repository.js';
import { createBoxBuildReviewsRepository } from './boxbuild.reviews.repository.js';

/** Composition root: the production service over request-scoped repositories. `db` is passed
 *  as well because every write opens its own transaction and builds its repository on it. */
const service = (req: Request) =>
  withNotifications(
    createBoxBuildProductionService({
      db: req.db,
      repo: createBoxBuildProductionRepository(req.db),
      boxbuild: createBoxBuildRepository(req.db),
      quotes: createBoxBuildQuotesRepository(req.db),
      reviews: createBoxBuildReviewsRepository(req.db),
      poPi: createPoPiRepository(req.db),
      orders: createOrderRepository(req.db),
      rfq: createRfqService({ repo: createRfqRepository(req.db) }),
      presign: (key) => presignGetUrl(key),
      log: req.log,
    }),
    boxbuildProductionEvents,
  );

const uuidParam = (req: Request, name: string, label: string): string => {
  const value = req.params[name];
  if (!isUuid(value)) throw createError(400, `Invalid ${label} id`);
  return value;
};

/** The vendor-side caller: its own org from the membership, the customer's project from the
 *  path. The customer org is never taken from the request — the RFQ share decides it. */
const vendorCtx = (req: Request): VendorProductionCtx => {
  if (!req.membership) throw createError(403, 'No vendor membership');
  return {
    projectId: uuidParam(req, 'projectId', 'project'),
    vendorOrgId: req.membership.orgId,
    membershipId: req.membership.membershipId,
  };
};

/**
 * HTTP layer for box build production. The customer's dashboard is mounted at
 * /customer/orgs/:orgId/boxbuild; the vendor's production endpoints at
 * /vendor/orgs/:orgId/boxbuild. Every vendor write answers 200 with the whole updated
 * production, so the client replaces its copy rather than patching it.
 */
export const boxbuildProductionController = {
  getCustomerDashboard: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const projectId = uuidParam(req, 'projectId', 'project');
    res.json(await service(req).getCustomerDashboard(req.membership.orgId, projectId));
  },

  getVendorProduction: async (req: Request, res: Response): Promise<void> => {
    const ctx = vendorCtx(req);
    res.json(await service(req).getVendorProduction(ctx.projectId, ctx.vendorOrgId));
  },

  updateProduction: async (req: Request, res: Response): Promise<void> => {
    const data: UpdateProductionInput = req.body;
    res.json(await service(req).updateProduction(vendorCtx(req), data));
  },

  startStage: async (req: Request, res: Response): Promise<void> => {
    const data: StageNoteInput = req.body;
    res.json(await service(req).startStage(vendorCtx(req), req.params.stage, data));
  },

  completeStage: async (req: Request, res: Response): Promise<void> => {
    const data: StageNoteInput = req.body;
    res.json(await service(req).completeStage(vendorCtx(req), req.params.stage, data));
  },

  setStageStatus: async (req: Request, res: Response): Promise<void> => {
    const data: StageStatusInput = req.body;
    res.json(await service(req).setStageStatus(vendorCtx(req), req.params.stage, data));
  },

  registerUnits: async (req: Request, res: Response): Promise<void> => {
    const data: RegisterUnitsInput = req.body;
    res.json(await service(req).registerUnits(vendorCtx(req), data));
  },

  recordRun: async (req: Request, res: Response): Promise<void> => {
    const ctx = vendorCtx(req);
    const unitId = uuidParam(req, 'unitId', 'unit');
    const data: RecordRunInput = req.body;
    const result = await service(req).recordRun(ctx, unitId, data);
    req.log.info(
      { projectId: ctx.projectId, unitId, stage: data.stage, verdict: data.verdict },
      'box build unit run recorded',
    );
    res.json(result);
  },

  updateRework: async (req: Request, res: Response): Promise<void> => {
    const ctx = vendorCtx(req);
    const ticketId = uuidParam(req, 'ticketId', 'rework ticket');
    const data: UpdateReworkInput = req.body;
    res.json(await service(req).updateRework(ctx, ticketId, data));
  },

  attachMedia: async (req: Request, res: Response): Promise<void> => {
    const data: AttachMediaInput = req.body;
    res.json(await service(req).attachMedia(vendorCtx(req), data));
  },

  deleteMedia: async (req: Request, res: Response): Promise<void> => {
    const ctx = vendorCtx(req);
    const mediaId = uuidParam(req, 'mediaId', 'media');
    res.json(await service(req).deleteMedia(ctx, mediaId));
  },
};
