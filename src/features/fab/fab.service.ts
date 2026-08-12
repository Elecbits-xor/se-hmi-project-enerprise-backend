import createError from 'http-errors';
import { toFabProject, toFabQuote } from './fab.dto.js';
import type { FabQuoteService } from './fab.quote.service.js';
import type { FabRepository } from './fab.repository.js';
import type { FabProject, FabQuote } from './fab.types.js';
import type { CreateFabProjectInput } from './fab-schemas/index.js';

/**
 * Fabrication business logic. Factory function + DI (no classes). Row -> response
 * mapping lives in the DTO module; this file is rules + orchestration.
 */
export const createFabService = (deps: {
  repo: FabRepository;
  quotes: FabQuoteService;
}) => {
  const { repo, quotes } = deps;

  /**
   * Create a fabrication project, link its Gerber archives, and quote it.
   *
   * Three phases, and the boundaries between them are the point:
   *
   *   1. one transaction inserts the project and claims its files;
   *   2. the vendor is called with NO transaction open — a slow or hung API would
   *      otherwise pin a connection and hold row locks for its duration;
   *   3. a second transaction records the quote run.
   *
   * A vendor failure therefore cannot roll back phase 1. The customer keeps a project
   * they fully configured, and the failure is recorded as a quote they can retry —
   * which is the whole reason the quote call sits outside the create transaction.
   */
  const createProject = async (
    input: CreateFabProjectInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<FabProject> => {
    const { gerberFileIds, name, description, buildType, pcbQuantity } = input;

    const row = await repo.createWithFiles(
      {
        orgId: ctx.orgId,
        createdByMembershipId: ctx.membershipId,
        name,
        description,
        buildType,
        pcbQuantity,
        baseMaterial: input.baseMaterial,
        pcbSpecification: input.pcbSpecification,
        packagingAndHandling: input.packagingAndHandling,
        testingQualityAndIdentification: input.testingQualityAndIdentification,
        electricalAndSurface: input.electricalAndSurface,
        // Absent for the substrates that have no such section — NULL, not {}.
        edgeAndMechanical: 'edgeAndMechanical' in input ? input.edgeAndMechanical : null,
        viasAndDrill: 'viasAndDrill' in input ? input.viasAndDrill : null,
        orderPreferences: input.orderPreferences,
      },
      gerberFileIds,
      ctx.membershipId,
    );

    const run = await quotes.quoteProject(input, {
      orgId: ctx.orgId,
      projectId: row.id,
      membershipId: ctx.membershipId,
    });

    // The linked files are exactly the (deduped) ids we just claimed — the create rolls
    // back unless every one was claimed, so there's no need to re-query.
    return toFabProject(
      row,
      [...new Set(gerberFileIds)],
      toFabQuote(run.quote, run.vendorQuotes),
    );
  };

  /** Fetch a project the caller's org owns, with its files and current quote. */
  const getProject = async (orgId: string, id: string): Promise<FabProject> => {
    const row = await repo.findById(orgId, id);
    // A cross-org id is a 404, not a 403 — the endpoint must not confirm that a row it
    // won't return exists.
    if (!row) throw createError(404, 'Project not found');

    const [gerberFileIds, run] = await Promise.all([
      repo.findLinkedGerberFileIds(orgId, id),
      quotes.getCurrentQuote(orgId, id),
    ]);

    const quote: FabQuote | null = run ? toFabQuote(run.quote, run.vendorQuotes) : null;
    return toFabProject(row, gerberFileIds, quote);
  };

  return { createProject, getProject };
};

export type FabService = ReturnType<typeof createFabService>;
