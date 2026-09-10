import type { DbClient } from "../../db/client.js";
import { toBoxBuildSummary } from "./projects.dto.js";
import { createProjectsRepository } from "./projects.repository.js";
import type { BoxBuildSummary, ProjectSource } from "./projects.types.js";

/**
 * The `boxbuild` project source — pages boxbuild_projects into its summary variant.
 * Same three steps as every source: query its own table (repo), map its rows to its
 * variant (dto), return the page. Registered in projects.source.ts.
 */
export const createBoxBuildSource = (
  db: DbClient,
): ProjectSource<BoxBuildSummary> => {
  const repo = createProjectsRepository(db);
  return {
    list: async (orgId, opts) => {
      const page = await repo.listBoxBuild(orgId, opts);
      return {
        projects: page.rows.map(toBoxBuildSummary),
        total: page.total,
      };
    },
  };
};
