import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createBoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import type { CreateBoxBuildQuoteOfferInput } from './boxbuild.quotes.schema.js';
import { createBoxBuildQuotesService } from './boxbuild.quotes.service.js';

/** Composition root: the quotes service with a request-scoped repository, the RFQ service that
 *  gates vendor access, and the request logger. */
const service = (req: Request) =>
  createBoxBuildQuotesService({
    repo: createBoxBuildQuotesRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
    log: req.log,
  });

/**
 * HTTP layer for box build quotes, vendor side — mounted at /vendor/orgs/:orgId/boxbuild. The
 * vendor org is the caller's own (loadMembership resolved it from the path); the customer org is
 * derived from the project through the RFQ share, never taken from the request.
 */
export const boxbuildQuotesController = {
  /** Create the caller's offer header. Any vendor member of the org may quote. */
  createOfferAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: CreateBoxBuildQuoteOfferInput = req.body;
    const offer = await service(req).createOfferAsVendor(
      {
        vendorOrgId: req.membership.orgId,
        projectId,
        membershipId: req.membership.membershipId,
      },
      data,
    );

    res.status(201).json(offer);
  },

  /** The vendor org's offers on a project (team's + own), each with its saved categories and the
   *  ones still missing, plus the forwarded pick. Any vendor member of the org may read. */
  listOffersAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(
      await service(req).listOffersAsVendor({
        vendorOrgId: req.membership.orgId,
        projectId,
      }),
    );
  },
};
