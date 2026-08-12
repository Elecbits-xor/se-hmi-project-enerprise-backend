import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createQuotationRepository } from './component-sourcing.quotation.repository.js';
import { createQuotationService } from './component-sourcing.quotation.service.js';
import { createQuoteRepository } from './component-sourcing.quote.repository.js';
import { createComponentSourcingRepository } from './component-sourcing.repository.js';
import type {
  CreateProjectInput,
  SelectOfferInput,
} from './component-sourcing.schema.js';
import { createComponentSourcingService } from './component-sourcing.service.js';

/** Composition root: wire the service with request-scoped repositories. */
const service = (req: Request) =>
  createComponentSourcingService({
    repo: createComponentSourcingRepository(req.db),
    quotes: createQuoteRepository(req.db),
  });

/** Composition root for the read-side quotations service. */
const quotationService = (req: Request) =>
  createQuotationService({
    quotations: createQuotationRepository(req.db),
  });

/**
 * HTTP layer for component sourcing. The route chain has already authenticated the
 * caller, loaded their membership, and validated the body — so here we read the
 * resolved context and delegate.
 */
export const componentSourcingController = {
  createProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const data: CreateProjectInput = req.body;
    const project = await service(req).createProject(data, {
      orgId: req.membership.orgId,
      membershipId: req.membership.membershipId,
    });

    res.status(201).json(project);
  },

  /**
   * Platform (god-mode) variant: create a component-sourcing project FOR the customer org
   * named in the path. The route confirmed the caller is platform staff and that the org
   * exists (loadTargetOrg); the project is owned by that customer org but attributed to the
   * acting admin's membership for provenance. Reuses the same createProject as the customer.
   */
  createProjectForOrg: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');

    const { orgId } = req.params;
    const data: CreateProjectInput = req.body;
    const project = await service(req).createProject(data, {
      orgId,
      membershipId: req.membership.membershipId,
    });

    res.status(201).json(project);
  },

  getProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid project id');

    res.json(await service(req).getProject(req.membership.orgId, id));
  },

  getQuotations: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { bomFileId } = req.params;
    if (!isUuid(bomFileId)) throw createError(400, 'Invalid BOM file id');

    res.json(await quotationService(req).getQuotations(req.membership.orgId, bomFileId));
  },

  selectOffer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { lineId } = req.params;
    if (!isUuid(lineId)) throw createError(400, 'Invalid line id');

    const { offerId }: SelectOfferInput = req.body;
    const result = await service(req).selectOffer(req.membership.orgId, lineId, offerId);

    res.json(result);
  },
};
