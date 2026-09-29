import type { DbClient } from '../../db/client.js';
import { createBoxBuildProductionRepository } from '../boxbuild/boxbuild.production.repository.js';
import { createBoxBuildPhaseReader } from '../boxbuild/boxbuild.production.service.js';
import { toBoxBuildSummary, UNSTARTED_BOXBUILD_STATE } from './projects.dto.js';
import { createProjectsRepository } from './projects.repository.js';
import type { BoxBuildSummary, ProjectSource } from './projects.types.js';

/**
 * The `boxbuild` project source — pages boxbuild_projects into its summary variant.
 * Same three steps as every source: query its own table (repo), map its rows to its
 * variant (dto), return the page. Registered in projects.source.ts.
 */
export const createBoxBuildSource = (db: DbClient): ProjectSource<BoxBuildSummary> => {
  const repo = createProjectsRepository(db);
  const phases = createBoxBuildPhaseReader(createBoxBuildProductionRepository(db));
  return {
    list: async (orgId, opts) => {
      const page = await repo.listBoxBuild(orgId, opts);
      const stateById = await phases.statesOf(
        orgId,
        page.rows.map((row) => row.id),
      );
      return {
        projects: page.rows.map((row) =>
          toBoxBuildSummary(row, stateById.get(row.id) ?? UNSTARTED_BOXBUILD_STATE),
        ),
        total: page.total,
      };
    },
  };
};
