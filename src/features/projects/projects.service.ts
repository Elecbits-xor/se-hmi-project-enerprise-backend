import createError from 'http-errors';
import type { ProjectType } from '../../shared/constants/constants.js';
import type { BoxBuildPhaseReader } from '../boxbuild/boxbuild.production.service.js';
import type { DetailFetcher } from './projects.detail.js';
import { toProjectSummary } from './projects.dto.js';
import type { ProjectsRepository } from './projects.repository.js';
import type { ListProjectsQuery } from './projects.schema.js';
import type { ProjectDetail, ProjectList, ProjectSource } from './projects.types.js';

/**
 * Projects business logic. Factory + DI, no classes. Per-type querying + mapping lives
 * behind the `ProjectSource` strategies (one per type); a mixed list is driven by the
 * `projects` supertype via the repo. The service just resolves the right path and shapes
 * the page envelope, so it never changes as new project types are added.
 */
export const createProjectsService = (deps: {
  sources: Record<ProjectType, ProjectSource>;
  repo: ProjectsRepository;
  detail: Record<ProjectType, DetailFetcher>;
  boxbuildPhases: Pick<BoxBuildPhaseReader, 'statesOf'>;
}) => {
  const { sources, repo, detail, boxbuildPhases } = deps;

  /**
   * A page of the org's projects, newest first by default. With a `type` it pages that
   * kind's own table; without one it pages EVERY kind off the `projects` supertype (sort
   * and pagination on one table, so it's correct at any depth), tagging each row with its
   * kind and mapping to that kind's summary variant.
   */
  const listProjects = async (
    orgId: string,
    query: ListProjectsQuery,
  ): Promise<ProjectList> => {
    const { type, search, sort, limit, offset } = query;

    if (type) {
      const { projects, total } = await sources[type].list(orgId, {
        search,
        sort,
        limit,
        offset,
      });
      return { projects, pagination: { total, limit, offset } };
    }

    const { rows, total } = await repo.listAll(orgId, { search, sort, limit, offset });
    // A box build summary carries its derived phase and lock; one query covers the page's box builds.
    const states = await boxbuildPhases.statesOf(
      orgId,
      rows.filter((row) => row.type === 'boxbuild').map((row) => row.id),
    );
    return {
      projects: rows.map((row) => toProjectSummary(row, states)),
      pagination: { total, limit, offset },
    };
  };

  /**
   * Platform (god-mode) variant: one project's full detail, whatever its kind. The target org
   * is guaranteed to exist by `loadTargetOrg` on the route; here we resolve the project's kind
   * from the supertype (404 if the org has no such project), then delegate to that kind's own
   * detail fetcher — the result is tagged with `type`.
   */
  const getOrgProject = async (
    orgId: string,
    projectId: string,
  ): Promise<ProjectDetail> => {
    const project = await repo.findByIdWithType(orgId, projectId);
    if (!project) throw createError(404, 'Project not found');
    return detail[project.type](orgId, projectId);
  };

  return { listProjects, getOrgProject };
};

export type ProjectsService = ReturnType<typeof createProjectsService>;
