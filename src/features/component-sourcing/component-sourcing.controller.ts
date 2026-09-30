import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createPoPiRepository } from '../po-pi/po-pi.repository.js';
import { createQuotationRepository } from './component-sourcing.quotation.repository.js';
import { createQuotationService } from './component-sourcing.quotation.service.js';
import { createQuoteRepository } from './component-sourcing.quote.repository.js';
import { createComponentSourcingRepository } from './component-sourcing.repository.js';
import type {
  AttachBomsInput,
  CreateProjectInput,
  SetSelectionsInput,
  UpdateProjectInput,
} from './component-sourcing.schema.js';
import { createComponentSourcingService } from './component-sourcing.service.js';

/** Composition root: wire the service with request-scoped repositories. */
const service = (req: Request) =>
  createComponentSourcingService({
    repo: createComponentSourcingRepository(req.db),
    quotes: createQuoteRepository(req.db),
    poPi: createPoPiRepository(req.db),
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

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(await service(req).getProject(req.membership.orgId, projectId));
  },

  getQuotations: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { bomFileId } = req.params;
    if (!isUuid(bomFileId)) throw createError(400, 'Invalid BOM file id');

    res.json(await quotationService(req).getQuotations(req.membership.orgId, bomFileId));
  },

  /** What each vendor's accepted lines come to — one row per PO the customer will raise. */
  getVendorTotals: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(await service(req).getVendorTotals(req.membership.orgId, projectId));
  },

  /** Accept (or clear) forwarded quotes across a project's lines — bulk, one transaction. */
  setSelections: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: SetSelectionsInput = req.body;
    res.json(await service(req).setSelections(req.membership.orgId, projectId, data));
  },
  /** Reshape a project before it goes out: rename, restrike quantities, drop lines. */
  updateProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: UpdateProjectInput = req.body;
    const project = await service(req).updateProject(
      req.membership.orgId,
      projectId,
      data,
    );

    req.log.info(
      {
        orgId: req.membership.orgId,
        projectId,
        linesUpdated: data.lines?.length ?? 0,
        linesRemoved: data.removeLineIds?.length ?? 0,
        renamed: data.name !== undefined,
      },
      'project reshaped before sharing',
    );

    res.json(project);
  },
  /** Attach already-uploaded BOM files to a project, materialising their line items. */
  attachBoms: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: AttachBomsInput = req.body;
    const project = await service(req).attachBoms(
      req.membership.orgId,
      projectId,
      data,
      req.membership.membershipId,
    );

    req.log.info(
      { orgId: req.membership.orgId, projectId, bomFiles: data.bomFileIds.length },
      'BOM files attached to an existing project',
    );

    res.status(201).json(project);
  },
};
