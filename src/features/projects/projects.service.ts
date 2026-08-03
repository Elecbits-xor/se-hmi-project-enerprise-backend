import type { ProjectType } from '../../shared/constants/constants.js';
import type { ListProjectsQuery } from './projects.schema.js';
import type { ProjectList, ProjectSource } from './projects.types.js';

/**
 * Projects business logic. Factory + DI, no classes. The per-type querying + mapping
 * lives behind the `ProjectSource` strategies (one per project type); this service
 * just resolves the source for the requested type and shapes the page envelope, so it
 * never changes as new project types are added.
 */
export const createProjectsService = (deps: {
  sources: Record<ProjectType, ProjectSource>;
}) => {
  const { sources } = deps;

  /**
   * A page of the org's projects of the requested `type`, newest first. `sources` is
   * total over ProjectType, so the lookup is always defined — a new type registers its
   * source and works here with no change.
   */
  const listProjects = async (
    orgId: string,
    query: ListProjectsQuery,
  ): Promise<ProjectList> => {
    const { type, search, limit, offset } = query;
    const { projects, total } = await sources[type].list(orgId, {
      search,
      limit,
      offset,
    });
    return { projects, pagination: { total, limit, offset } };
  };

  return { listProjects };
};

export type ProjectsService = ReturnType<typeof createProjectsService>;
