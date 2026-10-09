import type { DbClient } from '../../db/client.js';
import { toSourcingSummary } from './projects.dto.js';
import { createProjectsRepository } from './projects.repository.js';
import type { SourcingSummary, ProjectSource } from './projects.types.js';

/**
 * The sourcing project source — pages sourcing_projects into its summary variant.
 * This is the template every new project type follows: query its own table (repo), map
 * its rows to its variant (dto), return the page. Register it in projects.source.ts.
 *
 * The file and these identifiers say `sourcing` while the project TYPE this handles is still the
 * enum value `'component_sourcing'` — which is what `projects.type` stores and what the API
 * publishes. That split is deliberate and temporary: renaming the enum value is a breaking change
 * for the frontend and is planned separately (note 78). Do not "align" them here.
 */
export const createSourcingSource = (db: DbClient): ProjectSource<SourcingSummary> => {
  const repo = createProjectsRepository(db);
  return {
    list: async (orgId, opts) => {
      const page = await repo.listSourcing(orgId, opts);
      return {
        projects: page.rows.map(toSourcingSummary),
        total: page.total,
      };
    },
  };
};
