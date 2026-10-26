import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { fabQuoteEvents } from '../notifications/emitters/projects.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createPoPiRepository } from '../po-pi/po-pi.repository.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createFabQuoteRepository } from './fab.quote.repository.js';
import { createPackagingRepository } from '../packaging/packaging.repository.js';
import { createUomRepository } from '../uom/uom.repository.js';
import { createFabRepository } from './fab.repository.js';
import { createFabQuoteService } from './fab.quote.service.js';
import type {
  AddFabQuoteInput,
  SetFabAcceptedQuoteInput,
  SetFabForwardedOfferInput,
} from './fab.quotes.schema.js';

/** Composition root: build the fab-quote service with a request-scoped repository + logger, and
 *  the RFQ service that gates vendor access + tracks submission status. */
const service = (req: Request) =>
  withNotifications(
    createFabQuoteService({
      repo: createFabQuoteRepository(req.db),
      log: req.log,
      rfq: createRfqService({ repo: createRfqRepository(req.db) }),
      poPi: createPoPiRepository(req.db),
      uoms: createUomRepository(req.db),
      packagings: createPackagingRepository(req.db),
      projects: createFabRepository(req.db),
    }),
    fabQuoteEvents,
  );

/**
 * HTTP layer for fab quotes. Vendor side today: mounted on the vendor tree at
 * /vendor/orgs/:vendorOrgId/fab. The vendor org is the caller's own org (loadMembership
 * resolved it); the customer org is derived from the project. Access is by vendor membership.
 */
export const fabQuotesController = {
  addOfferAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: AddFabQuoteInput = req.body;
    const offer = await service(req).addOfferAsVendor(
      {
        vendorOrgId: req.membership.orgId,
        projectId,
        membershipId: req.membership.membershipId,
      },
      data,
    );

    res.status(201).json(offer);
  },

  /** Set (or clear, with `offerId: null`) which of the vendor org's offers is forwarded to the
   *  client. Owner-only on the route. */
  setForwardedOfferAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: SetFabForwardedOfferInput = req.body;
    const selection = await service(req).setForwardedOfferAsVendor(
      {
        vendorOrgId: req.membership.orgId,
        projectId,
        membershipId: req.membership.membershipId,
      },
      data,
    );

    res.json(selection);
  },

  /** Update an existing offer — the service enforces that only its author or an org owner may
   *  modify it. */
  updateOfferAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId, offerId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
    if (!isUuid(offerId)) throw createError(400, 'Invalid offer id');

    const data: AddFabQuoteInput = req.body;
    const offer = await service(req).updateOfferAsVendor(
      {
        vendorOrgId: req.membership.orgId,
        projectId,
        offerId,
        membershipId: req.membership.membershipId,
        role: req.membership.role,
      },
      data,
    );

    res.json(offer);
  },

  /** List the vendor org's own offers on a project (team's + own) + its forwarded pick. Any
   *  vendor member of the org may read. */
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

  /**
   * Re-fetch the external providers' prices for a project that already exists.
   *
   * The automatic run happens once, on create — this is the way back when a provider was down,
   * rate-limited, or refusing a spec that has since been corrected. Only the platform vendor may
   * call it, because the offers it produces are attributed to that org.
   *
   * 200 with a count rather than 202: the providers are called inline and the caller is a person
   * waiting to see whether a price appeared.
   */
  refreshProviderQuotesAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(
      await service(req).refreshApiQuotes({
        vendorOrgId: req.membership.orgId,
        projectId,
      }),
    );
  },

  /** Customer view: every quoting org's forwarded offer on the customer's project (the compare
   *  list) + which selection they've accepted. Scoped to the caller's own org; any member reads. */
  listForwardedOffersForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(await service(req).listForwardedOffers(req.membership.orgId, projectId));
  },

  /** Customer accepts one forwarded quote, or clears it (`selectionId: null`). Owner-only on the
   *  route — it's what checkout charges. */
  setAcceptedQuoteForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: SetFabAcceptedQuoteInput = req.body;
    res.json(await service(req).setAcceptedQuote(req.membership, projectId, data));
  },
};
