import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createBoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import { createBoxBuildSopRepository } from './boxbuild.sop.repository.js';
import type {
  IssueAssemblySopInput,
  SaveAssemblySopInput,
} from './boxbuild.sop.schema.js';
import { createBoxBuildSopService, type SopActor } from './boxbuild.sop.service.js';

/** Composition root: the SOP service with request-scoped repositories, and the RFQ gate the
 *  vendor side shares with the quote routes. */
const service = (req: Request) =>
  createBoxBuildSopService({
    db: req.db,
    repo: createBoxBuildSopRepository(req.db),
    quotes: createBoxBuildQuotesRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
    log: req.log,
  });

const projectIdOf = (req: Request): string => {
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return projectId;
};

/** The caller and the project from the path. The org is the caller's own vendor org — the
 *  customer org is derived from the project through the RFQ share, never taken from the request. */
const actorOf = (req: Request): SopActor => {
  if (!req.membership) throw createError(403, 'No vendor membership');
  return {
    vendorOrgId: req.membership.orgId,
    projectId: projectIdOf(req),
    membershipId: req.membership.membershipId,
  };
};

/**
 * HTTP layer for box build assembly SOPs: the vendor's working copy and its issue, mounted at
 * /vendor/orgs/:orgId/boxbuild, and the customer's read of what was issued, mounted at
 * /customer/orgs/:orgId/boxbuild. loadMembership resolved the org from the path on both.
 */
export const boxbuildSopController = {
  getSop: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getForVendor(actorOf(req)));
  },

  /** 201 when the save created the SOP, 200 when it replaced the working copy. */
  saveSop: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const data: SaveAssemblySopInput = req.body;
    const { created, sop } = await service(req).saveForVendor(actor, data);
    res.status(created ? 201 : 200).json(sop);
  },

  /** Owners only — enforced on the route, as forwarding a quote is. */
  issueSop: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const data: IssueAssemblySopInput = req.body;
    res.json(await service(req).issueForVendor(actor, data));
  },

  /** Owners only — enforced on the route. */
  withdrawSop: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).withdrawForVendor(actorOf(req)));
  },

  deleteSop: async (req: Request, res: Response): Promise<void> => {
    await service(req).deleteForVendor(actorOf(req));
    res.status(204).end();
  },

  /** Customer: the SOPs vendors have issued on the caller's project. Any member with quote
   *  access may read. */
  listIssuedForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(
      await service(req).listIssuedForCustomer({
        customerOrgId: req.membership.orgId,
        projectId: projectIdOf(req),
      }),
    );
  },
};
