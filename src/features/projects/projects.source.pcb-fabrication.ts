import type { DbClient } from '../../db/client.js';
import { toPcbFabricationSummary } from './projects.dto.js';
import { createProjectsRepository } from './projects.repository.js';
import type { PcbFabricationSummary, ProjectSource } from './projects.types.js';

/**
 * The `pcb_fabrication` project source — pages fab_projects into its summary variant.
 * Same three steps as every source: query its own table (repo), map its rows to its
 * variant (dto), return the page. Registered in projects.source.ts.
 */
export const createPcbFabricationSource = (
  db: DbClient,
): ProjectSource<PcbFabricationSummary> => {
  const repo = createProjectsRepository(db);
  return {
    list: async (orgId, opts) => {
      const page = await repo.listFabrication(orgId, opts);
      return {
        projects: page.rows.map(toPcbFabricationSummary),
        total: page.total,
      };
    },
  };
};
