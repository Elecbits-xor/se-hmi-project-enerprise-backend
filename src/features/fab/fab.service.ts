import type { ProjectReferenceService } from '../project-references/index.js';
import createError from 'http-errors';
import type { ProjectCopyService } from '../project-copy/project-copy.service.js';
import { toFabProject } from './fab.dto.js';
import type { FabQuoteService } from './fab.quote.service.js';
import type { FabQuoteRepository } from './fab.quote.repository.js';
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
  /*
   * The quote SHEET, for the one field the project response carries: which selection the
   * customer accepted. The repository rather than the quote service, because the service's only
   * route to it lists every vendor's offers — and reading the whole sheet to learn one id is the
   * cost this field exists to remove.
   */
  quoteSheets: Pick<FabQuoteRepository, 'findQuoteByProject'>;
  sourcing: Pick<ProjectCopyService, 'autoSourceFabrication'>;
  /** The optional "link this to one of my projects" field on create (docs/43 §8). Only the
   *  two calls the create path needs — it neither lists nor removes. */
  references: Pick<ProjectReferenceService, 'assertTargetOwned' | 'addReference'>;
}) => {
  const { repo, quotes, quoteSheets, sourcing, references } = deps;

  /** The accepted selection on a project, or null when nothing is accepted (or never quoted). */
  const acceptedSelectionOf = async (
    orgId: string,
    projectId: string,
  ): Promise<string | null> =>
    (await quoteSheets.findQuoteByProject(orgId, projectId))?.acceptedOrgSelectionId ??
    null;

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
    // Null for a project the admin console creates for a customer: it records no creator.
    ctx: { orgId: string; membershipId: string | null },
  ): Promise<FabProject> => {
    const { gerberFileIds, name, description, buildType, pcbQuantity } = input;

    /*
     * Checked BEFORE anything is written. Naming a project you do not own is the only
     * realistic way this part fails, and catching it here means the caller gets a 404
     * rather than a project they did not ask for carrying no link (docs/43 §8).
     */
    if (input.referencedProjectId) {
      await references.assertTargetOwned({ orgId: ctx.orgId }, input.referencedProjectId);
    }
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

    /*
     * The optional link, now that the project it hangs off exists.
     *
     * Not inside the creating transaction — the repository opens and closes its own, and
     * there is no service-level one to join without reshaping this service. Having
     * validated the target above, the only thing left that can fail here is the database.
     *
     * Deliberately not swallowed: this is something the caller asked for in their payload,
     * so failing quietly would hand them a project and silently drop half the request.
     */
    if (input.referencedProjectId) {
      await references.addReference(
        { orgId: ctx.orgId, membershipId: ctx.membershipId ?? undefined },
        { projectId: row.id, referencedProjectId: input.referencedProjectId },
      );
    }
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

    /*
     * Re-read rather than reusing the ids we just claimed.
     *
     * The response now carries each archive's NAME and SIZE, and neither is in the request —
     * only ids are. The create rolls back unless every id was claimed, so this reads back
     * exactly what was linked; it is one query for a field the Summary would otherwise have to
     * fetch from the document store itself.
     */
    return toFabProject(
      row,
      await repo.findGerberFiles(ctx.orgId, row.id),
      await customerOf(row.id),
      // A project that was just created has no quote sheet yet, so this is null by construction.
      null,
    );
  };

  /** Fetch a project the caller's org owns, with its files. The quote is fetched separately
   *  (its own endpoint), not bundled into the project read. */
  const getProject = async (orgId: string, id: string): Promise<FabProject> => {
    const row = await repo.findById(orgId, id);
    // A cross-org id is a 404, not a 403 — the endpoint must not confirm that a row it
    // won't return exists.
    if (!row) throw createError(404, 'Project not found');

    const gerberFiles = await repo.findGerberFiles(orgId, id);
    return toFabProject(
      row,
      gerberFiles,
      await customerOf(row.id),
      await acceptedSelectionOf(orgId, id),
    );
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
