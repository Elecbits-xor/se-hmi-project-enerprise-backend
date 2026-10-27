import type { ProjectReferenceService } from '../project-references/index.js';
import createError from 'http-errors';
import type { ProjectCopyService } from '../project-copy/project-copy.service.js';
import { toAssemblyProject } from './assembly.dto.js';
import type { AssemblyQuotesService } from './assembly.quotes.service.js';
import type { AssemblyQuotesRepository } from './assembly.quotes.repository.js';
import type { AssemblyRepository } from './assembly.repository.js';
import type { CreateAssemblyProjectInput } from './assembly.schema.js';
import type { AssemblyProject, OwnAssemblyProject } from './assembly.types.js';

/**
 * Assembly business logic. Factory function + DI (no classes). Row -> response
 * mapping lives in the DTO module; this file is only rules + orchestration.
 */
export const createAssemblyService = (deps: {
  repo: AssemblyRepository;
  sourcing: Pick<ProjectCopyService, 'autoSourceAssembly'>;
  quotes: Pick<AssemblyQuotesService, 'quoteProjectByGhp'>;
  /*
   * Read-only, for one field: whether a quote has been accepted. The project detail carries it
   * so the header's Send RFQ knows the RFQ is closed WITHOUT fetching every vendor's full quote
   * on every tab — the same reason fab's service takes this dep.
   */
  quoteSheets: Pick<AssemblyQuotesRepository, 'findQuoteByProject'>;
  /** The optional "link this to one of my projects" field on create (docs/43 §8). Only the
   *  two calls the create path needs — it neither lists nor removes. */
  references: Pick<ProjectReferenceService, 'assertTargetOwned' | 'addReference'>;
}) => {
  const { repo, sourcing, quotes, quoteSheets, references } = deps;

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
   * Create an assembly project for the caller's org, link its files, and source it through
   * elecbits. The insert + file claim + elecbits share is one transaction; the copy into
   * elecbits' customer portal and the copy's RFQ to GHP run after it commits, because the S3
   * file copy must not hold a transaction open. That second phase is best-effort and can never
   * fail or roll back the customer's create.
   */
  const createProject = async (
    input: CreateAssemblyProjectInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<AssemblyProject> => {
    const { bomFileIds, gerberFileIds, pnpFileIds, ...project } = input;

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
        name: project.name,
        description: project.description,
        buildType: project.buildType,
        assembledPcbDeliveryLeadTime: project.assembledPcbDeliveryLeadTime,
        componentAndBomDetails: project.componentAndBomDetails,
        assemblyConfiguration: project.assemblyConfiguration,
        testingQualityAndInspection: project.testingQualityAndInspection,
        packagingAndLogistics: project.packagingAndLogistics,
      },
      { bomFileIds, gerberFileIds, pnpFileIds },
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
    // Elecbits' own copy, sent on to GHP, then GHP's rate-card price stored on it as GHP's quote
    // and mirrored onto this project. Neither step throws.
    const sourced = await sourcing.autoSourceAssembly({
      projectId: row.id,
      customerOrgId: ctx.orgId,
    });
    if (sourced) {
      await quotes.quoteProjectByGhp(input, {
        orgId: sourced.sourcedOrgId,
        projectId: sourced.sourcedProjectId,
        quotedByOrgId: sourced.vendorOrgId,
      });
    }

    /*
     * Re-read rather than rebuild from the input ids.
     *
     * The ids alone were enough while the response carried only ids — the create rolls back
     * unless every one was claimed, so they were known to be right. The response now carries
     * each file's NAME and SIZE too, and those live on the rows, not in the request. One query
     * on a create is the cheap half of saving the Summary a document-store read on every open.
     */
    return toAssemblyProject(
      row,
      await repo.findLinkedFiles(ctx.orgId, row.id),
      await customerOf(row.id),
      // A project that was just created has no quote sheet yet, so this is null by construction.
      null,
    );
  };

  /** Fetch a project the caller's org owns, with its linked files. */
  const getProject = async (orgId: string, id: string): Promise<AssemblyProject> => {
    const row = await repo.findById(orgId, id);
    // A cross-org id is a 404, not a 403 — the endpoint must not confirm that a row
    // it won't return exists.
    if (!row) throw createError(404, 'Project not found');

    const linkedFiles = await repo.findLinkedFiles(orgId, id);

    return toAssemblyProject(
      row,
      linkedFiles,
      await customerOf(row.id),
      await acceptedSelectionOf(orgId, id),
    );
  };

  /**
   * The project as its OWNER reads it: `getProject` plus where it was copied from. Only the
   * customer tree's GET calls this — the vendor RFQ view reuses `getProject`.
   */
  const getOwnProject = async (
    orgId: string,
    id: string,
  ): Promise<OwnAssemblyProject> => ({
    ...(await getProject(orgId, id)),
    origin: await repo.findOrigin(id, orgId),
  });

  return { createProject, getProject, getOwnProject };
};

export type AssemblyService = ReturnType<typeof createAssemblyService>;
