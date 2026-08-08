import type { DbClient } from '../../db/client.js';
import { toPcbAssemblySummary } from './projects.dto.js';
import { createProjectsRepository } from './projects.repository.js';
import type { PcbAssemblySummary, ProjectSource } from './projects.types.js';

/**
 * The `pcb_assembly` project source — pages assembly_projects into its summary
 * variant. Same three steps as every source: query its own table (repo), map its
 * rows to its variant (dto), return the page. Registered in projects.source.ts.
 */
export const createPcbAssemblySource = (
  db: DbClient,
): ProjectSource<PcbAssemblySummary> => {
  const repo = createProjectsRepository(db);
  return {
    list: async (orgId, opts) => {
      const page = await repo.listPcbAssembly(orgId, opts);
      return {
        projects: page.rows.map(toPcbAssemblySummary),
        total: page.total,
      };
    },
  };
};
