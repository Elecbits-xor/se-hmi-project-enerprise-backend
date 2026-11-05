import type { Request, Response } from 'express';
import createError from 'http-errors';
import {
  isTimelineProjectType,
  type TimelineProjectType,
} from '../../shared/constants/constants.js';
import { isUuid } from '../../shared/helpers/helpers.js';
import { sourcingEvents } from '../notifications/emitters/sourcing.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createPoPiRepository } from '../po-pi/po-pi.repository.js';
import {
  createDistributorCategoriesRepository,
  createDistributorCategoriesService,
} from '../distributor-categories/index.js';
import { createLineCategoryRepository } from './sourcing.line-category.repository.js';
import { createLineCategoryService } from './sourcing.line-category.service.js';
import { createMaterialCodeRepository } from './sourcing.material-codes.repository.js';
import { createMaterialCodeService } from './sourcing.material-codes.service.js';
import { createQuotationRepository } from './sourcing.quotation.repository.js';
import { createQuotationService } from './sourcing.quotation.service.js';
import { createQuoteRepository } from './sourcing.quote.repository.js';
import { createSourcingRepository } from './sourcing.repository.js';
import type {
  CreateProjectInput,
  EditBomInput,
  SetLineCategoryInput,
  SetSelectionsInput,
  UpdateProjectInput,
} from './sourcing.schema.js';
import { createProjectCopyRepository } from '../project-copy/project-copy.repository.js';
import { createProjectCopyService } from '../project-copy/project-copy.service.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createSourcingService } from './sourcing.service.js';
import { createSourcingTimelineRepository } from './sourcing.timeline.repository.js';
import { createSourcingTimelineService } from './sourcing.timeline.service.js';
import { creatorMembershipId } from '../../middleware/authorize.js';

/** Composition root: wire the service with request-scoped repositories. */
const service = (req: Request) =>
  createSourcingService({
    repo: createSourcingRepository(req.db),
    quotes: createQuoteRepository(req.db),
    poPi: createPoPiRepository(req.db),
    projectCopy: createProjectCopyService({
      repo: createProjectCopyRepository(req.db),
      rfq: createRfqService({ repo: createRfqRepository(req.db) }),
      log: req.log,
    }),
  });

/** The service for the customer's own routes. The platform create shares `createProject`, so
 *  only the customer handlers take the wrapped service — god-mode creates stay silent. */
const customerService = (req: Request) => withNotifications(service(req), sourcingEvents);

/** Composition root for the read-side quotations service. */
const quotationService = (req: Request) =>
  createQuotationService({
    quotations: createQuotationRepository(req.db),
    distributorCategories: createDistributorCategoriesService({
      repo: createDistributorCategoriesRepository(req.db),
      log: req.log,
    }),
  });

/** Composition root for a BOM line's hand-chosen category. */
const lineCategoryService = (req: Request) =>
  createLineCategoryService({
    repo: createLineCategoryRepository(req.db),
    log: req.log,
  });

/** Composition root for minting the org's own part codes from a project's BOM. */
const materialCodeService = (req: Request) =>
  createMaterialCodeService({
    repo: createMaterialCodeRepository(req.db),
    // The same service the quotations read files a part with, so a code minted here and the
    // category shown there cannot be reached by two different ladders.
    distributorCategories: createDistributorCategoriesService({
      repo: createDistributorCategoriesRepository(req.db),
    }),
    log: req.log,
  });

/** Composition root for the read-side timeline service. */
const timelineService = (req: Request) =>
  createSourcingTimelineService({ repo: createSourcingTimelineRepository(req.db) });

/**
 * HTTP layer for component sourcing. The route chain has already authenticated the
 * caller, loaded their membership, and validated the body — so here we read the
 * resolved context and delegate.
 */
export const sourcingController = {
  createProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const data: CreateProjectInput = req.body;
    const project = await customerService(req).createProject(data, {
      orgId: req.membership.orgId,
      membershipId: creatorMembershipId(req),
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

    res.json(await service(req).getOwnProject(req.membership.orgId, projectId));
  },

  getQuotations: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { bomFileId } = req.params;
    if (!isUuid(bomFileId)) throw createError(400, 'Invalid BOM file id');

    res.json(await quotationService(req).getQuotations(req.membership.orgId, bomFileId));
  },

  /** File a line's part the automatic categories left under Other, for this project. */
  setLineCategory: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { lineId } = req.params;
    if (!isUuid(lineId)) throw createError(400, 'Invalid line id');

    const data: SetLineCategoryInput = req.body;
    res.json(
      await lineCategoryService(req).setCategory(
        req.membership.orgId,
        lineId,
        data,
        req.membership.membershipId,
      ),
    );
  },

  /** Mint the org's own part codes for every line of the project that has an MPN and no part. */
  generateMaterialCodes: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(
      await materialCodeService(req).generateForProject(
        req.membership.orgId,
        projectId,
        req.membership.membershipId,
      ),
    );
  },

  /** What each vendor's accepted lines come to — one row per PO the customer will raise. */
  getVendorTotals: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(await service(req).getVendorTotals(req.membership.orgId, projectId));
  },

  /** Where the project stands — derived from the records each stage belongs to. */
  getTimeline: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(await timelineService(req).getTimeline(req.membership.orgId, projectId));
  },

  /**
   * Platform variant: the same timeline for a project of the customer org in the path. The
   * route confirmed the caller is platform staff and that the org exists (loadTargetOrg).
   */
  getTimelineForOrg: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');

    const { orgId, projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(await timelineService(req).getTimeline(orgId, projectId));
  },

  /**
   * Vendor portal: this vendor's own journey on a sourcing, fab or assembly project shared with
   * it. Gated by the same check as opening the project (a share, and a live relationship), and a
   * 404 for a box build rather than an empty timeline — its production stages are not this one.
   */
  getVendorTimeline: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const vendorOrgId = req.membership.orgId;
    const { customerOrgId, type } = await createRfqService({
      repo: createRfqRepository(req.db),
    }).resolveSharedProject(projectId, vendorOrgId);
    if (!isTimelineProjectType(type)) throw createError(404, 'Project not found');

    res.json(
      await timelineService(req).getVendorTimeline(
        customerOrgId,
        projectId,
        vendorOrgId,
        type,
      ),
    );
  },

  /**
   * The customer and platform timeline for a fab or assembly project. A factory rather than two
   * near-identical handlers: the kind is all that differs, and it is fixed by the router the
   * handler is mounted on. The org comes from the path on the platform (loadTargetOrg proved
   * it) and from the membership everywhere else.
   */
  getTimelineOfKind:
    (kind: TimelineProjectType, portal: 'customer' | 'platform') =>
    async (req: Request, res: Response): Promise<void> => {
      if (!req.membership) {
        throw createError(
          403,
          portal === 'customer' ? 'No organization membership' : 'No platform membership',
        );
      }

      const { projectId } = req.params;
      if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

      const orgId = portal === 'customer' ? req.membership.orgId : req.params.orgId;
      res.json(await timelineService(req).getTimeline(orgId, projectId, kind));
    },

  /** Accept (or clear) forwarded quotes across a project's lines — bulk, one transaction. */
  setSelections: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: SetSelectionsInput = req.body;
    res.json(await customerService(req).setSelections(req.membership, projectId, data));
  },

  /** Rename a project or rewrite its description, before an ordinary vendor has its RFQ. */
  /** Replace a project's lines with its edited BOM; the lines go back to sourcing. */
  editBom: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const data: EditBomInput = req.body;
    const project = await service(req).editBom(req.membership.orgId, projectId, data);

    // Every line of the project is replaced, so it is worth being able to say who and when.
    req.log.info(
      {
        orgId: req.membership.orgId,
        projectId,
        boardsCount: data.boardsCount,
        bomFileIds: data.files.map((file) => file.id),
        membershipId: req.membership.membershipId,
      },
      'sourcing project bom edited',
    );
    res.json(project);
  },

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
        renamed: data.name !== undefined,
        descriptionChanged: data.description !== undefined,
      },
      'sourcing project details updated',
    );

    res.json(project);
  },
};
