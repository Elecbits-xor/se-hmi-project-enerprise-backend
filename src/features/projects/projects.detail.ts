import type { DbClient } from '../../db/client.js';
import type { ProjectType } from '../../shared/constants/constants.js';
import { createAssemblyRepository } from '../assembly/assembly.repository.js';
import { createAssemblyService } from '../assembly/assembly.service.js';
import { createComponentSourcingRepository } from '../component-sourcing/component-sourcing.repository.js';
import { createQuoteRepository } from '../component-sourcing/component-sourcing.quote.repository.js';
import { createComponentSourcingService } from '../component-sourcing/component-sourcing.service.js';
import type { ProjectDetail } from './projects.types.js';

/**
 * Platform detail dispatch: fetch ONE project's full, kind-specific detail, tagged with its
 * kind. Each fetcher delegates to that kind's OWN detail service — the same one the customer
 * per-kind GET uses — so the platform view can't drift from what the owner sees. The org
 * scoping / 404 comes from that service (it's org-scoped by construction).
 *
 * `DETAIL_FETCHERS` is a TOTAL map over ProjectType, so adding a kind fails to compile until
 * its fetcher is registered here (the same discipline as SOURCE_FACTORIES). This is the one
 * place the projects feature reaches into the per-kind features — a composition seam, like
 * the checkout contributor registry.
 */
export type DetailFetcher = (orgId: string, id: string) => Promise<ProjectDetail>;

const DETAIL_FETCHERS: { [T in ProjectType]: (db: DbClient) => DetailFetcher } = {
  component_sourcing: (db) => {
    const service = createComponentSourcingService({
      repo: createComponentSourcingRepository(db),
      quotes: createQuoteRepository(db),
    });
    return async (orgId, id) => ({
      type: 'component_sourcing',
      project: await service.getProject(orgId, id),
    });
  },
  pcb_assembly: (db) => {
    const service = createAssemblyService({ repo: createAssemblyRepository(db) });
    return async (orgId, id) => ({
      type: 'pcb_assembly',
      project: await service.getProject(orgId, id),
    });
  },
};

/** Instantiate every kind's detail fetcher with the request-scoped db. */
export const buildProjectDetailFetchers = (
  db: DbClient,
): Record<ProjectType, DetailFetcher> => {
  const entries = Object.entries(DETAIL_FETCHERS) as [
    ProjectType,
    (db: DbClient) => DetailFetcher,
  ][];
  return Object.fromEntries(entries.map(([type, make]) => [type, make(db)])) as Record<
    ProjectType,
    DetailFetcher
  >;
};
