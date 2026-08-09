import type { ProjectType } from '../../shared/constants/constants.js';
import { toProjectSummary } from './projects.dto.js';
import type { ProjectsRepository } from './projects.repository.js';
import type { ListProjectsQuery } from './projects.schema.js';
import type { ProjectList, ProjectSource } from './projects.types.js';

/**
 * Projects business logic. Factory + DI, no classes. Per-type querying + mapping lives
 * behind the `ProjectSource` strategies (one per type); a mixed list is driven by the
 * `projects` supertype via the repo. The service just resolves the right path and shapes
 * the page envelope, so it never changes as new project types are added.
 */
export const createProjectsService = (deps: {
  sources: Record<ProjectType, ProjectSource>;
  repo: ProjectsRepository;
}) => {
  const { sources, repo } = deps;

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
    return {
      projects: rows.map(toProjectSummary),
      pagination: { total, limit, offset },
    };
  };

  return { listProjects };
};

export type ProjectsService = ReturnType<typeof createProjectsService>;
