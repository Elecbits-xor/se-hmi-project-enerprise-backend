import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createProjectsRepository } from './projects.repository.js';
import type { ListProjectsQuery } from './projects.schema.js';
import { buildProjectSources } from './projects.source.js';
import { createProjectsService } from './projects.service.js';

/** Composition root: wire the service with the request-scoped project sources (per-type)
 *  and the repository (the cross-type, supertype-driven list). */
const service = (req: Request) =>
  createProjectsService({
    sources: buildProjectSources(req.db),
    repo: createProjectsRepository(req.db),
  });

/**
 * HTTP layer for projects. The route chain has authenticated the caller, loaded
 * their membership, and validated the query — so here we read the resolved context
 * and delegate.
 */
export const projectsController = {
  listProjects: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    // Parsed + defaulted by validateQuery (see the route).
    const query: ListProjectsQuery = res.locals.query;
    res.json(await service(req).listProjects(req.membership.orgId, query));
  },
};
