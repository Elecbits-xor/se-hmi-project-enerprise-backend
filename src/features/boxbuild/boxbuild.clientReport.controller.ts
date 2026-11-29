import type { Request, RequestHandler, Response } from 'express';
import createError from 'http-errors';
import { validateBody } from '../../middleware/validateBody.js';
import type { BoxBuildClientReportKind } from '../../shared/constants/constants.js';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createBoxBuildClientReportRepository } from './boxbuild.clientReport.repository.js';
import {
  clientReportKindSchema,
  saveClientReportSchemas,
  type SaveClientReportInput,
} from './boxbuild.clientReport.schema.js';
import {
  createBoxBuildClientReportService,
  type ClientReportActor,
} from './boxbuild.clientReport.service.js';
import { createBoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';

/** Composition root: the client report service with request-scoped repositories, and the RFQ
 *  gate the vendor side shares with the quote routes. */
const service = (req: Request) =>
  createBoxBuildClientReportService({
    db: req.db,
    repo: createBoxBuildClientReportRepository(req.db),
    projects: createBoxBuildQuotesRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
    log: req.log,
  });

const projectIdOf = (req: Request): string => {
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return projectId;
};

const kindOf = (req: Request): BoxBuildClientReportKind => {
  const parsed = clientReportKindSchema.safeParse(req.params.kind);
  if (!parsed.success) {
    throw createError(
      400,
      `Invalid report kind; expected one of ${clientReportKindSchema.options.join(', ')}`,
    );
  }
  return parsed.data;
};

/** The caller and the project from the path; the org is the caller's own vendor org. */
const actorOf = (req: Request): ClientReportActor => {
  if (!req.membership) throw createError(403, 'No vendor membership');
  return {
    vendorOrgId: req.membership.orgId,
    projectId: projectIdOf(req),
    membershipId: req.membership.membershipId,
  };
};

/**
 * `validateBody` for the save, against the schema of the path's `:kind`, which no middleware
 * built at mount time can know. An unknown kind is a 400.
 */
export const validateClientReportBody: RequestHandler = (req, res, next) =>
  validateBody(saveClientReportSchemas[kindOf(req)], { maxIssues: 50 })(req, res, next);

/**
 * HTTP layer for box build client reports: the vendor's reports and their publication, mounted
 * at /vendor/orgs/:orgId/boxbuild, and the customer's read of what was published, mounted at
 * /customer/orgs/:orgId/boxbuild. loadMembership resolved the org from the path on both.
 */
export const boxbuildClientReportController = {
  listReports: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).listForVendor(actorOf(req)));
  },

  /** 201 when the save created the report, 200 when it replaced it. A save publishes, so it
   *  carries the client quote publish's permission, on the route. */
  saveReport: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const data: SaveClientReportInput = req.body;
    const { created, report } = await service(req).saveForVendor(
      actor,
      kindOf(req),
      data,
    );
    res.status(created ? 201 : 200).json({ report });
  },

  /** The same permission as the save, on the route. */
  withdrawReport: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    res.json({ report: await service(req).withdrawForVendor(actor, kindOf(req)) });
  },

  /** Customer: the reports vendors have published on the caller's project. */
  listPublishedForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(
      await service(req).listPublishedForCustomer({
        customerOrgId: req.membership.orgId,
        projectId: projectIdOf(req),
      }),
    );
  },
};
