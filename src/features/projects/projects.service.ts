import createError from 'http-errors';
import type { ProjectType } from '../../shared/constants/constants.js';
import type { BoxBuildPhaseReader } from '../boxbuild/boxbuild.production.service.js';
import type { ProjectCopyRepository } from '../project-copy/project-copy.repository.js';
import type { DetailFetcher } from './projects.detail.js';
import { toAdminProject, toProjectSummary } from './projects.dto.js';
import type { ProjectsRepository } from './projects.repository.js';
import type { ListAdminProjectsQuery, ListProjectsQuery } from './projects.schema.js';
import type {
  AdminProjectDetail,
  AdminProjectList,
  ProjectDetail,
  ProjectList,
  ProjectSource,
} from './projects.types.js';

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
  // Narrowed to the one read the admin detail needs, so this service cannot start copying
  // projects — that belongs to the project-copy feature and its own rules.
  copyLinks: Pick<ProjectCopyRepository, 'findExistingCopy'>;
}) => {
  const { sources, repo, detail, boxbuildPhases, copyLinks } = deps;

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

  /**
   * The admin console's project list: what this org owns and what was shared with it, in one
   * page, newest first.
   *
   * One repository call rather than two, because the two halves have to interleave. Paging them
   * separately and merging in the client cannot produce an honest total — see
   * `repo.listForAdmin`.
   */
  const listAdminProjects = async (
    orgId: string,
    query: ListAdminProjectsQuery,
  ): Promise<AdminProjectList> => {
    const { limit, offset } = query;
    const { rows, total } = await repo.listForAdmin(orgId, query);
    return { projects: rows.map(toAdminProject), pagination: { total, limit, offset } };
  };

  /**
   * One project, opened from the admin console.
   *
   * Two orgs are in play and they are not interchangeable: `orgId` is the admin's, which decides
   * whether the project may be opened at all, and `ownerOrgId` is the project's, which the kind's
   * detail fetcher needs to read it. On a shared project those differ — that is what makes it
   * shared — so passing the admin's org to the fetcher would 404 every project a customer sent
   * in, and passing the owner's to the gate would let anyone open anything.
   *
   * 404 rather than 403 when there is no reach: whether a project id exists in some org this
   * admin has nothing to do with is not a fact worth confirming.
   *
   * `share` is this org's own RFQ row when the project was sent in to it, and the only source of
   * who sent it, when, and where our quote stands — none of which the spec carries.
   */
  const getAdminProject = async (
    orgId: string,
    projectId: string,
  ): Promise<AdminProjectDetail> => {
    const access = await repo.findAdminProjectAccess(orgId, projectId);
    if (!access) throw createError(404, 'Project not found');

    /*
     * Asked for only on a project this org does NOT own, because a copy is what an org does with
     * somebody else's: `project_links` is keyed by (origin, copy org), and an owned project would
     * have the same org on both ends. Skipping it also keeps an owned read at one round trip.
     */
    const copy =
      access.source === 'shared'
        ? await copyLinks.findExistingCopy(projectId, orgId)
        : undefined;

    return {
      source: access.source,
      ownerOrg: { id: access.ownerOrgId, name: access.ownerOrgName },
      // Passed straight through: the repository resolves it from the same row that decided
      // access, so it cannot describe a share this caller does not hold.
      share: access.share,
      copiedProjectId: copy?.copyProjectId ?? null,
      project: await detail[access.type](access.ownerOrgId, projectId),
    };
  };

  return { getAdminProject, listAdminProjects, listProjects, getOrgProject };
};

export type ProjectsService = ReturnType<typeof createProjectsService>;
