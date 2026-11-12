import type { Request, Response } from 'express';
import createError from 'http-errors';
import {
  BOX_BUILD_LINE_KINDS,
  type BoxBuildLineKind,
} from '../../shared/constants/constants.js';
import { isUuid } from '../../shared/helpers/helpers.js';
import { boxbuildQuoteEvents } from '../notifications/emitters/boxbuild.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createBoxBuildProductionRepository } from './boxbuild.production.repository.js';
import { createBoxBuildPhaseReader } from './boxbuild.production.service.js';
import { createBoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import { createBoxBuildReviewsRepository } from './boxbuild.reviews.repository.js';
import type {
  CreateBoxBuildQuoteOfferInput,
  SaveBoxBuildQuoteLineInput,
  SetBoxBuildAcceptedQuoteInput,
  SetBoxBuildForwardedOfferInput,
  UpdateBoxBuildQuoteOfferInput,
} from './boxbuild.quotes.schema.js';
import { createBoxBuildQuotesService } from './boxbuild.quotes.service.js';

/** Composition root: the quotes service with a request-scoped repository, the reviews repository
 *  the approval gate reads, the RFQ service that gates vendor access, and the request logger. The
 *  PO/PI check that freezes an accept lives in the repository, inside the accept's transaction. */
const service = (req: Request) =>
  withNotifications(
    createBoxBuildQuotesService({
      repo: createBoxBuildQuotesRepository(req.db),
      reviews: createBoxBuildReviewsRepository(req.db),
      rfq: createRfqService({ repo: createRfqRepository(req.db) }),
      phases: createBoxBuildPhaseReader(createBoxBuildProductionRepository(req.db)),
      log: req.log,
    }),
    boxbuildQuoteEvents,
  );

const isLineKind = (value: string): value is BoxBuildLineKind =>
  (BOX_BUILD_LINE_KINDS as readonly string[]).includes(value);

/**
 * HTTP layer for box build quotes: the vendor side, mounted at /vendor/orgs/:orgId/boxbuild, and
 * the customer's compare and accept, mounted at /customer/orgs/:orgId/boxbuild. On the vendor side
 * the org is the caller's own vendor org and the customer org is derived from the project through
 * the RFQ share, never taken from the request. On the customer side the org is the project owner.
 * loadMembership resolved the org from the path on both.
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

  /** Forward one of the org's offers to the customer, or withdraw it (`offerId: null`). Owners
   *  only — enforced on the route. */
  setForwardedOfferAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: SetBoxBuildForwardedOfferInput = req.body;
    res.json(
      await service(req).setForwardedOfferAsVendor(
        {
          vendorOrgId: req.membership.orgId,
          projectId,
          membershipId: req.membership.membershipId,
        },
        data,
      ),
    );
  },

  /** Edit an offer's header. The service allows only the offer's author or an org owner. */
  updateOfferAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId, offerId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
    if (!isUuid(offerId)) throw createError(400, 'Invalid offer id');

    const data: UpdateBoxBuildQuoteOfferInput = req.body;
    res.json(
      await service(req).updateOfferAsVendor(
        {
          vendorOrgId: req.membership.orgId,
          projectId,
          offerId,
          membershipId: req.membership.membershipId,
          role: req.membership.role,
        },
        data,
      ),
    );
  },

  /** Save one category of an offer. The service allows only the offer's author or an org
   *  owner. An unknown line kind is a 404 — it names a resource that does not exist. */
  saveLineAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId, offerId, lineKind } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
    if (!isUuid(offerId)) throw createError(400, 'Invalid offer id');
    if (!isLineKind(lineKind)) throw createError(404, `Unknown line kind "${lineKind}"`);

    const data: SaveBoxBuildQuoteLineInput = req.body;
    res.json(
      await service(req).saveLineAsVendor(
        {
          vendorOrgId: req.membership.orgId,
          projectId,
          offerId,
          lineKind,
          membershipId: req.membership.membershipId,
          role: req.membership.role,
        },
        data,
      ),
    );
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

  /** Customer: every vendor org's forwarded quote on the caller's project, and the accepted one.
   *  Any member of the customer org may read. */
  listForwardedQuotesForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(
      await service(req).listForwardedQuotesForCustomer({
        customerOrgId: req.membership.orgId,
        projectId,
      }),
    );
  },

  /** Customer: accept one forwarded quote, or clear the choice (`selectionId: null`). Owners
   *  only — enforced on the route. */
  setAcceptedQuoteForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: SetBoxBuildAcceptedQuoteInput = req.body;
    res.json(
      await service(req).setAcceptedQuoteForCustomer(
        {
          customerOrgId: req.membership.orgId,
          projectId,
          membershipId: req.membership.membershipId,
        },
        data,
      ),
    );
  },
};
