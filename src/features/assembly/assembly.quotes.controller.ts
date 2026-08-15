import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createAssemblyQuotesRepository } from './assembly.quotes.repository.js';
import type {
  AddAssemblyQuoteInput,
  ForwardAssemblyQuoteInput,
} from './assembly.quotes.schema.js';
import { createAssemblyQuotesService } from './assembly.quotes.service.js';

/** Composition root: build the assembly-quotes service with a request-scoped repository. */
const service = (req: Request) =>
  createAssemblyQuotesService({ repo: createAssemblyQuotesRepository(req.db) });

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

  /** Forward one of the platform org's team member offers to the client (tier 2). Gated to
   *  platform admins/owners on the route. */
  forwardOffer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');

    const { orgId, projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: ForwardAssemblyQuoteInput = req.body;
    const selection = await service(req).forwardOffer(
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

  forwardOfferAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: ForwardAssemblyQuoteInput = req.body;
    const selection = await service(req).forwardOfferAsVendor(
      {
        vendorOrgId: req.membership.orgId,
        projectId,
        membershipId: req.membership.membershipId,
      },
      data,
    );

    res.json(selection);
  },
};
