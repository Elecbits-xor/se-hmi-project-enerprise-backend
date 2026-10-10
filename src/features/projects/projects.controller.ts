import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createBoxBuildProductionRepository } from '../boxbuild/boxbuild.production.repository.js';
import { createBoxBuildPhaseReader } from '../boxbuild/boxbuild.production.service.js';
import { buildProjectDetailFetchers } from './projects.detail.js';
import { createProjectsRepository } from './projects.repository.js';
import type { ListAdminProjectsQuery, ListProjectsQuery } from './projects.schema.js';
import { createProjectCopyRepository } from '../project-copy/project-copy.repository.js';
import { buildProjectSources } from './projects.source.js';
import { createProjectsService } from './projects.service.js';

/** Composition root: wire the service with the request-scoped project sources (per-type list),
 *  the repository (the cross-type, supertype-driven list), and the per-kind detail fetchers
 *  (the platform detail). */
const service = (req: Request) =>
  createProjectsService({
    sources: buildProjectSources(req.db),
    repo: createProjectsRepository(req.db),
    detail: buildProjectDetailFetchers(req.db),
    boxbuildPhases: createBoxBuildPhaseReader(createBoxBuildProductionRepository(req.db)),
    copyLinks: createProjectCopyRepository(req.db),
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

  /**
   * Platform (god-mode) variant: list a NAMED org's projects. Same listing as above, but the
   * org comes from the path — the route has already confirmed the caller is platform staff
   * (loadPlatformMembership), so access is by that, not by membership of the target org.
   */
  /**
   * `/admin/orgs/:orgId/projects`. The org comes from the path and the gate
   * (`loadAdminOrgAccess`) has already proved the caller belongs to it and that the console is
   * switched on, so this needs no face of its own — which is the point of the admin tree.
   */
  listAdminProjects: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = req.params;
    const query: ListAdminProjectsQuery = res.locals.query;
    res.json(await service(req).listAdminProjects(orgId, query));
  },

  /**
   * `/admin/orgs/:orgId/projects/:projectId`. The gate has proved the caller administers the org;
   * the service decides whether THIS project is in that org's reach, and on which footing.
   */
  getAdminProject: async (req: Request, res: Response): Promise<void> => {
    const { orgId, projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(await service(req).getAdminProject(orgId, projectId));
  },

  listOrgProjects: async (req: Request, res: Response): Promise<void> => {
    // orgId is validated and the org confirmed to exist by loadTargetOrg on the route.
    const { orgId } = req.params;
    const query: ListProjectsQuery = res.locals.query;
    res.json(await service(req).listProjects(orgId, query));
  },

  /**
   * Platform (god-mode) variant: one project's full, kind-tagged detail. The org comes from
   * the path (route confirmed platform staff + org exists); the service resolves the kind and
   * dispatches to that kind's detail service.
   */
  getOrgProject: async (req: Request, res: Response): Promise<void> => {
    const { orgId, projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(await service(req).getOrgProject(orgId, projectId));
  },
};
