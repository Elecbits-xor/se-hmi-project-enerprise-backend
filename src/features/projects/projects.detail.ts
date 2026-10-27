import { logger } from '../../config/logger.js';
import type { DbClient } from '../../db/client.js';
import type { ProjectType } from '../../shared/constants/constants.js';
import { createAssemblyQuotesRepository } from '../assembly/assembly.quotes.repository.js';
import { createAssemblyQuotesService } from '../assembly/assembly.quotes.service.js';
import { createAssemblyRepository } from '../assembly/assembly.repository.js';
import { createAssemblyService } from '../assembly/assembly.service.js';
import { createBoxBuildProductionRepository } from '../boxbuild/boxbuild.production.repository.js';
import { createBoxBuildPhaseReader } from '../boxbuild/boxbuild.production.service.js';
import { createBoxBuildRepository } from '../boxbuild/boxbuild.repository.js';
import { createBoxBuildService } from '../boxbuild/boxbuild.service.js';
import { createSourcingRepository } from '../sourcing/sourcing.repository.js';
import { createQuoteRepository } from '../sourcing/sourcing.quote.repository.js';
import { createProjectCopyRepository } from '../project-copy/project-copy.repository.js';
import {
  createProjectReferenceRepository,
  createProjectReferenceService,
} from '../project-references/index.js';
import { createProjectCopyService } from '../project-copy/project-copy.service.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createSourcingService } from '../sourcing/sourcing.service.js';
import { createFabQuoteRepository } from '../fab/fab.quote.repository.js';
import { createPackagingRepository } from '../packaging/packaging.repository.js';
import { createUomRepository } from '../uom/uom.repository.js';
import { createFabQuoteService } from '../fab/fab.quote.service.js';
import { createFabRepository } from '../fab/fab.repository.js';
import { createFabService } from '../fab/fab.service.js';
import { createPoPiRepository } from '../po-pi/po-pi.repository.js';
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
    const service = createSourcingService({
      repo: createSourcingRepository(db),
      quotes: createQuoteRepository(db),
      poPi: createPoPiRepository(db),
      // Neither of these is exercised on this path — detail reads do not create projects — but
      // the service takes them, and a stub would be a lie waiting for someone to call it.
      projectCopy: createProjectCopyService({
        repo: createProjectCopyRepository(db),
        rfq: createRfqService({ repo: createRfqRepository(db) }),
        log: logger,
      }),
      references: createProjectReferenceService({
        repo: createProjectReferenceRepository(db),
      }),
    });
    return async (orgId, id) => ({
      type: 'component_sourcing',
      project: await service.getProject(orgId, id),
    });
  },
  pcb_assembly: (db) => {
    const rfq = createRfqService({ repo: createRfqRepository(db) });
    const service = createAssemblyService({
      repo: createAssemblyRepository(db),
      // Create-only: sourcing and quotes are unused on this read path but required.
      sourcing: createProjectCopyService({
        repo: createProjectCopyRepository(db),
        rfq,
        log: logger,
      }),
      quotes: createAssemblyQuotesService({
        repo: createAssemblyQuotesRepository(db),
        log: logger,
        rfq,
        poPi: createPoPiRepository(db),
        uoms: createUomRepository(db),
        packagings: createPackagingRepository(db),
      }),
      // The same repository the quotes service uses, read-only, for the detail's
      // acceptance field — which is what keeps Send RFQ off the quotes list.
      quoteSheets: createAssemblyQuotesRepository(db),
      references: createProjectReferenceService({
        repo: createProjectReferenceRepository(db),
      }),
    });
    return async (orgId, id) => ({
      type: 'pcb_assembly',
      project: await service.getProject(orgId, id),
    });
  },
  pcb_fabrication: (db) => {
    // The only fetcher whose service needs a logger, because a fab project's detail read
    // goes through the quote service — the response carries the project's current quote.
    // There is no request in this seam, so it gets the app logger; this path only reads,
    // and the vendor calls that actually log live on the create path.
    const rfq = createRfqService({ repo: createRfqRepository(db) });
    const service = createFabService({
      repo: createFabRepository(db),
      quoteSheets: createFabQuoteRepository(db),
      quotes: createFabQuoteService({
        repo: createFabQuoteRepository(db),
        log: logger,
        // This path only reads (getProject); the rfq gate + poPi lock are unused here but the
        // deps are required, so wire the real ones from the same db.
        rfq,
        poPi: createPoPiRepository(db),
        uoms: createUomRepository(db),
        packagings: createPackagingRepository(db),
        projects: createFabRepository(db),
      }),
      // Create-only, like the rfq gate above: unused on this read path but required.
      sourcing: createProjectCopyService({
        repo: createProjectCopyRepository(db),
        rfq,
        log: logger,
      }),
      references: createProjectReferenceService({
        repo: createProjectReferenceRepository(db),
      }),
    });
    return async (orgId, id) => ({
      type: 'pcb_fabrication',
      project: await service.getProject(orgId, id),
    });
  },
  boxbuild: (db) => {
    const service = createBoxBuildService({
      repo: createBoxBuildRepository(db),
      poPi: createPoPiRepository(db),
      phases: createBoxBuildPhaseReader(createBoxBuildProductionRepository(db)),
      references: createProjectReferenceService({
        repo: createProjectReferenceRepository(db),
      }),
    });
    // No row -> response mapping here any more: the service returns the DTO, built in
    // boxbuild.dto.ts. This used to narrow the jsonb columns and stringify the dates
    // inline, which meant the detail read and GET /boxbuild/projects/:id could drift.
    return async (orgId, id) => ({
      type: 'boxbuild' as const,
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
