import type { DbClient } from '../../db/client.js';
import { toComponentSourcingSummary } from './projects.dto.js';
import { createProjectsRepository } from './projects.repository.js';
import type { ComponentSourcingSummary, ProjectSource } from './projects.types.js';

/**
 * The `component_sourcing` project source — pages sourcing_projects into its summary variant.
 * This is the template every new project type follows: query its own table (repo), map
 * its rows to its variant (dto), return the page. Register it in projects.source.ts.
 */
export const createComponentSourcingSource = (
  db: DbClient,
): ProjectSource<ComponentSourcingSummary> => {
  const repo = createProjectsRepository(db);
  return {
    list: async (orgId, opts) => {
      const page = await repo.listComponentSourcing(orgId, opts);
      return {
        projects: page.rows.map(toComponentSourcingSummary),
        total: page.total,
      };
    },
  };
};
