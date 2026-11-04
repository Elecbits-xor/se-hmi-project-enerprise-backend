import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { submissionEvents } from '../notifications/emitters/payments.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createSubmissionsRepository } from './submissions.repository.js';
import type {
  CreateSubmissionInput,
  ListSubmissionsQuery,
  UpdateSubmissionStatusInput,
} from './submissions.schema.js';
import { createSubmissionsService } from './submissions.service.js';

/** Composition root: build the submissions service with a request-scoped repository. */
const baseService = (req: Request) =>
  createSubmissionsService({ repo: createSubmissionsRepository(req.db) });

/** The service, announcing what it is told to. */
const service = (req: Request) => withNotifications(baseService(req), submissionEvents);

/**
 * HTTP layer for submissions. `authenticate` + `loadMembership` ran, so the org is resolved
 * from the route and `req.membership` is set; the body is already validated.
 */
export const submissionsController = {
  create: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const data: CreateSubmissionInput = req.body;
    // From the membership, never the body: the tree decides which face is writing. Only the
    // customer and vendor trees mount this route, so a platform face here is a mounting bug.
    const { portalType } = req.membership;
    if (portalType === 'platform') {
      throw createError(
        500,
        'Feedback submission is not available on the Platform Portal.',
      );
    }
    const submission = await service(req).create(
      {
        orgId: req.membership.orgId,
        membershipId: req.membership.membershipId,
        portalType,
      },
      data,
    );

    res.status(201).json(submission);
  },

  /** Platform (god-mode) inbox: list submissions across all orgs. */
  listForPlatform: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');

    const query: ListSubmissionsQuery = res.locals.query;
    res.json(await service(req).listForPlatform(query));
  },

  /** Platform (god-mode) triage: update a submission's status. */
  updateStatus: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid submission id');

    const { status }: UpdateSubmissionStatusInput = req.body;
    res.json(await service(req).updateStatus(id, status));
  },
};
