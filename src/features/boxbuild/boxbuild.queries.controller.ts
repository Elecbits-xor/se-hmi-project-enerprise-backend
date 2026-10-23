import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createBoxBuildIntakeRepository } from './boxbuild.intake.repository.js';
import { createBoxBuildProductionRepository } from './boxbuild.production.repository.js';
import { createBoxBuildPhaseReader } from './boxbuild.production.service.js';
import { createBoxBuildQueriesRepository } from './boxbuild.queries.repository.js';
import type {
  AnswerRequirementQueryInput,
  SlotNoteInput,
} from './boxbuild.queries.schema.js';
import {
  createBoxBuildQueriesService,
  type CustomerQueryCtx,
} from './boxbuild.queries.service.js';
import { createBoxBuildRepository } from './boxbuild.repository.js';

/** Composition root: the queries service over request-scoped repositories. `db` is passed as
 *  well because every write opens its own transaction and builds its repositories on it. */
export const queriesServiceFor = (req: Request) =>
  createBoxBuildQueriesService({
    db: req.db,
    repo: createBoxBuildQueriesRepository(req.db),
    boxbuild: createBoxBuildRepository(req.db),
    projectDocuments: createBoxBuildIntakeRepository(req.db),
    phases: createBoxBuildPhaseReader(createBoxBuildProductionRepository(req.db)),
    log: req.log,
  });

/** The customer and the project, from the membership and the path. Never the body. */
const customerCtx = (req: Request): CustomerQueryCtx => {
  if (!req.membership) throw createError(403, 'No organization membership');

  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

  return {
    orgId: req.membership.orgId,
    membershipId: req.membership.membershipId,
    projectId,
  };
};

export const queryIdOf = (req: Request): string => {
  const { queryId } = req.params;
  if (!isUuid(queryId)) throw createError(400, 'Invalid query id');
  return queryId;
};

/**
 * HTTP layer for requirement queries, customer side — mounted with the box build routes at
 * /customer/orgs/:orgId/boxbuild. `:orgId` owns the project; the service scopes every read and
 * write to it. The service writes its own log lines, since it is the one that knows whether an
 * answer's files also reached the section.
 */
export const boxbuildQueriesController = {
  listForCustomer: async (req: Request, res: Response): Promise<void> => {
    const ctx = customerCtx(req);
    res.json(await queriesServiceFor(req).listForCustomer(ctx.orgId, ctx.projectId));
  },

  answer: async (req: Request, res: Response): Promise<void> => {
    const input: AnswerRequirementQueryInput = req.body;
    res.json(
      await queriesServiceFor(req).answer(
        { ...customerCtx(req), queryId: queryIdOf(req) },
        input,
      ),
    );
  },

  putSlotNote: async (req: Request, res: Response): Promise<void> => {
    const input: SlotNoteInput = req.body;
    res.json(await queriesServiceFor(req).putSlotNote(customerCtx(req), input));
  },

  deleteSlotNote: async (req: Request, res: Response): Promise<void> => {
    await queriesServiceFor(req).deleteSlotNote(customerCtx(req), queryIdOf(req));
    res.status(204).end();
  },
};
