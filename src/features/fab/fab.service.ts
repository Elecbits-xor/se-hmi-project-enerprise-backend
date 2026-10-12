import createError from 'http-errors';
import type { ProjectCopyService } from '../project-copy/project-copy.service.js';
import { toFabProject } from './fab.dto.js';
import type { FabQuoteService } from './fab.quote.service.js';
import type { FabRepository } from './fab.repository.js';
import type { FabProject, OwnFabProject } from './fab.types.js';
import type { CreateFabProjectInput } from './fab-schemas/index.js';

/**
 * Fabrication business logic. Factory function + DI (no classes). Row -> response
 * mapping lives in the DTO module; this file is rules + orchestration.
 */
export const createFabService = (deps: {
  repo: FabRepository;
  quotes: FabQuoteService;
  sourcing: Pick<ProjectCopyService, 'autoSourceFabrication'>;
}) => {
  const { repo, quotes, sourcing } = deps;

  // The customer block every project response carries. A project row that exists always has
  // one, so a miss means the row was deleted between the two reads.
  const customerOf = async (projectId: string) => {
    const customer = await repo.findCustomer(projectId);
    if (!customer) throw createError(404, 'Project not found');
    return customer;
  };

  /**
   * Create a fabrication project, link its Gerber archives, and source it through elecbits.
   *
   * Two phases, and the boundary between them is the point:
   *
   *   1. one transaction inserts the project, claims its files, and shares its RFQ with
   *      elecbits;
   *   2. with NO transaction open, the project is copied into elecbits' customer portal, the
   *      copy's RFQ sent to JLCPCB, and the API providers priced on the copy as JLCPCB — a slow
   *      provider or S3 copy would otherwise pin a connection and hold row locks for its duration.
   *
   * Nothing in phase 2 can roll back phase 1. The customer keeps a project they fully
   * configured, and each step of phase 2 is best-effort and records its own failure.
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

    // Elecbits' own copy, sent on to JLCPCB. Never throws; null when either step didn't happen.
    const sourced = await sourcing.autoSourceFabrication({
      projectId: row.id,
      customerOrgId: ctx.orgId,
    });

    // The API price is JLCPCB's quote ON THE COPY, not elecbits' quote on the customer's
    // project: it reaches elecbits' customer side as JLCPCB's forwarded offer, and the customer
    // sees a price only once elecbits forwards one. Never throws, surfaced through the quote
    // endpoints rather than this response.
    if (sourced) {
      await quotes.quoteProjectByApi(input, {
        orgId: sourced.sourcedOrgId,
        projectId: sourced.sourcedProjectId,
        quotedByOrgId: sourced.vendorOrgId,
      });
    }

    // The linked files are exactly the (deduped) ids we just claimed — the create rolls
    // back unless every one was claimed, so there's no need to re-query.
    return toFabProject(row, [...new Set(gerberFileIds)], await customerOf(row.id));
  };

  /** Fetch a project the caller's org owns, with its files. The quote is fetched separately
   *  (its own endpoint), not bundled into the project read. */
  const getProject = async (orgId: string, id: string): Promise<FabProject> => {
    const row = await repo.findById(orgId, id);
    // A cross-org id is a 404, not a 403 — the endpoint must not confirm that a row it
    // won't return exists.
    if (!row) throw createError(404, 'Project not found');

    const gerberFileIds = await repo.findLinkedGerberFileIds(orgId, id);
    return toFabProject(row, gerberFileIds, await customerOf(row.id));
  };

  /**
   * The project as its OWNER reads it: `getProject` plus where it was copied from. Only the
   * customer tree's GET calls this — the vendor RFQ view reuses `getProject`.
   */
  const getOwnProject = async (orgId: string, id: string): Promise<OwnFabProject> => ({
    ...(await getProject(orgId, id)),
    origin: await repo.findOrigin(id, orgId),
  });

  return { createProject, getProject, getOwnProject };
};

export type FabService = ReturnType<typeof createFabService>;
