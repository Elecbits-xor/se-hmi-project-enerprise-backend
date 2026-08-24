import createError from 'http-errors';
import { toFabProject } from './fab.dto.js';
import type { FabQuoteService } from './fab.quote.service.js';
import type { FabRepository } from './fab.repository.js';
import type { FabProject } from './fab.types.js';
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
   * Create a fabrication project, link its Gerber archives, and quote it by API.
   *
   * Two phases, and the boundary between them is the point:
   *
   *   1. one transaction inserts the project and claims its files;
   *   2. the API providers are called with NO transaction open — a slow or hung provider
   *      would otherwise pin a connection and hold row locks for its duration.
   *
   * A provider failure therefore cannot roll back phase 1. The customer keeps a project
   * they fully configured, and each provider lands as an offer or a recorded failed
   * attempt — which is the whole reason the quote call sits outside the create transaction.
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

    // Fetch API quotes now, so the customer sees provider prices instantly. Best-effort and
    // self-contained (never throws): attributed to elecbits, surfaced through the quote
    // endpoints, not bundled into this project response.
    await quotes.quoteProjectByApi(input, { orgId: ctx.orgId, projectId: row.id });

    // The linked files are exactly the (deduped) ids we just claimed — the create rolls
    // back unless every one was claimed, so there's no need to re-query.
    return toFabProject(row, [...new Set(gerberFileIds)]);
  };

  /** Fetch a project the caller's org owns, with its files. The quote is fetched separately
   *  (its own endpoint), not bundled into the project read. */
  const getProject = async (orgId: string, id: string): Promise<FabProject> => {
    const row = await repo.findById(orgId, id);
    // A cross-org id is a 404, not a 403 — the endpoint must not confirm that a row it
    // won't return exists.
    if (!row) throw createError(404, 'Project not found');

    const gerberFileIds = await repo.findLinkedGerberFileIds(orgId, id);
    return toFabProject(row, gerberFileIds);
  };

  return { createProject, getProject };
};

export type FabService = ReturnType<typeof createFabService>;
