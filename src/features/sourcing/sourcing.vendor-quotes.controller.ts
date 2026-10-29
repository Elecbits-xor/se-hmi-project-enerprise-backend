import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import {
  createDistributorCategoriesRepository,
  createDistributorCategoriesService,
} from '../distributor-categories/index.js';
import { sourcingQuoteEvents } from '../notifications/emitters/sourcing.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createMirrorRepository } from './sourcing.mirror.repository.js';
import { createSourcingVendorQuotesRepository } from './sourcing.vendor-quotes.repository.js';
import { createSourcingVendorQuotesService } from './sourcing.vendor-quotes.service.js';
import type {
  AddSourcingQuotesInput,
  SetSourcingForwardedOffersInput,
  UpdateSourcingQuoteInput,
} from './sourcing.vendor-quotes.schema.js';

/** Composition root: the quoting service with a request-scoped repository + logger, and the RFQ
 *  service that gates vendor access and carries the submitted/pending status. */
const service = (req: Request) =>
  withNotifications(
    createSourcingVendorQuotesService({
      repo: createSourcingVendorQuotesRepository(req.db),
      mirror: createMirrorRepository(req.db),
      rfq: createRfqService({ repo: createRfqRepository(req.db) }),
      // What a catalogued part files under, for the component block on each quotable line — the
      // same service the customer's quotations read it through, so the two grids agree.
      distributorCategories: createDistributorCategoriesService({
        repo: createDistributorCategoriesRepository(req.db),
        log: req.log,
      }),
      log: req.log,
    }),
    sourcingQuoteEvents,
  );

/**
 * HTTP layer for component-sourcing vendor quotes, mounted on the vendor tree at
 * /vendor/orgs/:orgId/component-sourcing. The vendor org is the caller's own (`loadMembership`
 * resolved it); the customer org is derived from the project by the RFQ gate.
 */
export const sourcingVendorQuotesController = {
  /** The vendor's quoting grid for a project — its own offers only. Any vendor member may read. */
  listQuotesAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(
      await service(req).listQuotesAsVendor({
        vendorOrgId: req.membership.orgId,
        projectId,
      }),
    );
  },

  /** Bulk add/revise the caller's own prices across N lines. */
  addQuotesAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: AddSourcingQuotesInput = req.body;
    const result = await service(req).addQuotesAsVendor(
      {
        vendorOrgId: req.membership.orgId,
        projectId,
        membershipId: req.membership.membershipId,
      },
      data,
    );

    res.status(201).json(result);
  },

  /** Bulk forward / withdraw. Owner-only on the route — deciding what the customer sees is an org
   *  decision, not an individual quoter's. */
  setForwardedOffersAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: SetSourcingForwardedOffersInput = req.body;
    res.json(
      await service(req).setForwardedOffersAsVendor(
        {
          vendorOrgId: req.membership.orgId,
          projectId,
          membershipId: req.membership.membershipId,
        },
        data,
      ),
    );
  },

  /** Update one offer — the service enforces author-or-owner and the accept-lock. */
  updateQuoteAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId, offerId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
    if (!isUuid(offerId)) throw createError(400, 'Invalid offer id');

    const data: UpdateSourcingQuoteInput = req.body;
    res.json(
      await service(req).updateQuoteAsVendor(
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
};
