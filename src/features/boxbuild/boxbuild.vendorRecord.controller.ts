import type { Request, RequestHandler, Response } from 'express';
import createError from 'http-errors';
import { validateBody } from '../../middleware/validateBody.js';
import type { BoxBuildVendorRecordKind } from '../../shared/constants/constants.js';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createBoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import { createBoxBuildVendorRecordRepository } from './boxbuild.vendorRecord.repository.js';
import {
  saveVendorRecordSchemas,
  vendorRecordKindSchema,
  type SaveVendorRecordInput,
} from './boxbuild.vendorRecord.schema.js';
import {
  createBoxBuildVendorRecordService,
  type VendorRecordActor,
} from './boxbuild.vendorRecord.service.js';

/** Composition root: the vendor record service with request-scoped repositories. */
const service = (req: Request) =>
  createBoxBuildVendorRecordService({
    db: req.db,
    repo: createBoxBuildVendorRecordRepository(req.db),
    projects: createBoxBuildQuotesRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
    log: req.log,
  });

const kindOf = (req: Request): BoxBuildVendorRecordKind => {
  const parsed = vendorRecordKindSchema.safeParse(req.params.kind);
  if (!parsed.success) {
    throw createError(
      400,
      `Invalid record kind; expected one of ${vendorRecordKindSchema.options.join(', ')}`,
    );
  }
  return parsed.data;
};

const actorOf = (req: Request): VendorRecordActor => {
  if (!req.membership) throw createError(403, 'No vendor membership');
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return {
    vendorOrgId: req.membership.orgId,
    projectId,
    membershipId: req.membership.membershipId,
  };
};

/** `validateBody` for the save, against the schema of the path's `:kind`. */
export const validateVendorRecordBody: RequestHandler = (req, res, next) =>
  validateBody(saveVendorRecordSchemas[kindOf(req)], { maxIssues: 50 })(req, res, next);

/**
 * HTTP layer for box build vendor records, mounted at /vendor/orgs/:orgId/boxbuild only: the
 * customer has no route to them.
 */
export const boxbuildVendorRecordController = {
  getRecord: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getForVendor(actorOf(req), kindOf(req)));
  },

  /** 201 when the save created the record, 200 when it replaced it. */
  saveRecord: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const data: SaveVendorRecordInput = req.body;
    const { created, record } = await service(req).saveForVendor(
      actor,
      kindOf(req),
      data,
    );
    res.status(created ? 201 : 200).json({ record });
  },
};
