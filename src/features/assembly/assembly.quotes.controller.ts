import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { assemblyQuoteEvents } from '../notifications/emitters/assembly.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createPoPiRepository } from '../po-pi/po-pi.repository.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createAssemblyQuotesRepository } from './assembly.quotes.repository.js';
import type {
  AddAssemblyQuoteInput,
  SetAcceptedQuoteInput,
  SetForwardedOfferInput,
} from './assembly.quotes.schema.js';
import { createPackagingRepository } from '../packaging/packaging.repository.js';
import { createUomRepository } from '../uom/uom.repository.js';
import { createAssemblyQuotesService } from './assembly.quotes.service.js';

/** Composition root: build the assembly-quotes service with a request-scoped repository, the
 *  RFQ service that gates vendor access + tracks submission status, and the two global
 *  catalogues a priced cost line freezes its unit and packaging from. */
// The platform entry points (`addOffer`, `setForwardedOffer`) are not in the event map, so the
// god-mode routes this controller also serves stay silent.
const service = (req: Request) =>
  withNotifications(
    createAssemblyQuotesService({
      repo: createAssemblyQuotesRepository(req.db),
      log: req.log,
      rfq: createRfqService({ repo: createRfqRepository(req.db) }),
      poPi: createPoPiRepository(req.db),
      uoms: createUomRepository(req.db),
      packagings: createPackagingRepository(req.db),
    }),
    assemblyQuoteEvents,
  );

/**
 * HTTP layer for assembly quotes. Platform (god-mode) today: the route chain has confirmed
 * the caller is platform staff and that the customer org exists (loadTargetOrg). The offer is
 * owned by the customer's project but attributed to the acting platform org + member.
 */
export const assemblyQuotesController = {
  addOffer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');

    const { orgId, projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: AddAssemblyQuoteInput = req.body;
    const offer = await service(req).addOffer(
      {
        customerOrgId: orgId,
        projectId,
        quotedByOrgId: req.membership.orgId,
        membershipId: req.membership.membershipId,
      },
      data,
    );

    res.status(201).json(offer);
  },

  /** Set (or clear, with `offerId: null`) which of the platform org's team offers is forwarded
   *  to the client (tier 2). Gated to platform admins/owners on the route. */
  setForwardedOffer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');

    const { orgId, projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: SetForwardedOfferInput = req.body;
    const selection = await service(req).setForwardedOffer(
      {
        customerOrgId: orgId,
        projectId,
        quotedByOrgId: req.membership.orgId,
        membershipId: req.membership.membershipId,
      },
      data,
    );

    res.json(selection);
  },

  /**
   * Vendor variants — mounted on the vendor tree at /vendor/orgs/:vendorOrgId/assembly. The
   * vendor org is the caller's own org (loadMembership resolved it); the customer org is
   * derived from the project. Access is by vendor membership, not god-mode.
   */
  addOfferAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: AddAssemblyQuoteInput = req.body;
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

  setForwardedOfferAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: SetForwardedOfferInput = req.body;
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

    const data: AddAssemblyQuoteInput = req.body;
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

  /** List the vendor org's own offers on a project (team's + own) + its forwarded pick, so an
   *  owner can review them and choose one to forward. Any vendor member of the org may read. */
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

    const data: SetAcceptedQuoteInput = req.body;
    res.json(await service(req).setAcceptedQuote(req.membership, projectId, data));
  },
};
