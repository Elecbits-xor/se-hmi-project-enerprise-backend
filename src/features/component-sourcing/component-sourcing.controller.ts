import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createComponentSourcingRepository } from './component-sourcing.repository.js';
import type { CreateProjectInput } from './component-sourcing.schema.js';
import { createComponentSourcingService } from './component-sourcing.service.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Composition root: wire the service with a request-scoped repository. */
const service = (req: Request) =>
  createComponentSourcingService({
    repo: createComponentSourcingRepository(req.db),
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

  getProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!UUID_RE.test(id)) throw createError(400, 'Invalid project id');

    res.json(await service(req).getProject(req.membership.orgId, id));
  },
};
