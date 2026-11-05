import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { boxbuildReviewEvents } from '../notifications/emitters/boxbuild.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createBoxBuildRepository } from './boxbuild.repository.js';
import { createBoxBuildReviewsRepository } from './boxbuild.reviews.repository.js';
import type {
  SectionReviewNoteInput,
  UpdateChangeRequestInput,
} from './boxbuild.reviews.schema.js';
import { createBoxBuildReviewsService } from './boxbuild.reviews.service.js';

/** Composition root: the review service over request-scoped repositories, with the RFQ service
 *  that decides whether this vendor may see the project at all. */
const service = (req: Request) =>
  withNotifications(
    createBoxBuildReviewsService({
      repo: createBoxBuildRepository(req.db),
      reviews: createBoxBuildReviewsRepository(req.db),
      rfq: createRfqService({ repo: createRfqRepository(req.db) }),
      log: req.log,
    }),
    boxbuildReviewEvents,
  );

/**
 * HTTP layer for the per-vendor requirement review.
 *
 * On the VENDOR side `:orgId` is the caller's own vendor org (loadMembership confirmed the
 * membership) and the customer org is derived from the RFQ share inside the service — never
 * read from the request. On the CUSTOMER side `:orgId` is the project's owner.
 *
 * Vendor write paths address a section by `:sectionId`, the uuid the review list just returned,
 * rather than by `(section, boardIndex)` the way the customer's own form does. A reviewer always
 * has the ids in hand, and the alternative would double every path to cover both halves of that
 * address for no gain.
 */

/** The reviewing vendor + the project, from the membership and the path. Never the body. */
const vendorContext = (req: Request) => {
  if (!req.membership) throw createError(403, 'No vendor membership');

  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

  return {
    vendorOrgId: req.membership.orgId,
    projectId,
    membershipId: req.membership.membershipId,
  };
};

const sectionIdOf = (req: Request): string => {
  const { sectionId } = req.params;
  if (!isUuid(sectionId)) throw createError(400, 'Invalid section id');
  return sectionId;
};

const requestIdOf = (req: Request): string => {
  const { requestId } = req.params;
  if (!isUuid(requestId)) throw createError(400, 'Invalid change request id');
  return requestId;
};

export const boxbuildReviewsController = {
  /** The vendor's review screen: every section, its payload, and this vendor's verdict on it. */
  getReviewAsVendor: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getVendorReview(vendorContext(req)));
  },

  approveSectionAsVendor: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).approveSection(vendorContext(req), sectionIdOf(req)));
  },

  rejectSectionAsVendor: async (req: Request, res: Response): Promise<void> => {
    const { note }: SectionReviewNoteInput = req.body;
    res.json(
      await service(req).rejectSection(vendorContext(req), sectionIdOf(req), note),
    );
  },

  /** Ask the customer for a change — the write that reopens the section for them to edit. */
  requestChangesAsVendor: async (req: Request, res: Response): Promise<void> => {
    const { note }: SectionReviewNoteInput = req.body;
    res
      .status(201)
      .json(
        await service(req).requestChanges(vendorContext(req), sectionIdOf(req), note),
      );
  },

  resetSectionAsVendor: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).resetSection(vendorContext(req), sectionIdOf(req)));
  },

  updateChangeRequestAsVendor: async (req: Request, res: Response): Promise<void> => {
    const patch: UpdateChangeRequestInput = req.body;
    res.json(
      await service(req).updateChangeRequest(
        vendorContext(req),
        sectionIdOf(req),
        requestIdOf(req),
        patch,
      ),
    );
  },

  deleteChangeRequestAsVendor: async (req: Request, res: Response): Promise<void> => {
    await service(req).deleteChangeRequest(
      vendorContext(req),
      sectionIdOf(req),
      requestIdOf(req),
    );
    res.status(204).send();
  },

  approveAllAsVendor: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).setStatusForEverySection(vendorContext(req), 'approved'));
  },

  sendAllBackAsVendor: async (req: Request, res: Response): Promise<void> => {
    res.json(
      await service(req).setStatusForEverySection(
        vendorContext(req),
        'changes_requested',
      ),
    );
  },

  /** The customer's per-vendor lens over their own requirements. */
  listReviewsForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(await service(req).getProjectReviews(req.membership.orgId, projectId));
  },
};
