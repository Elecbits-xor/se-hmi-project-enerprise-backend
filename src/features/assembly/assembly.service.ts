import createError from 'http-errors';
import type { ProjectCopyService } from '../project-copy/project-copy.service.js';
import { toAssemblyProject } from './assembly.dto.js';
import type { AssemblyQuotesService } from './assembly.quotes.service.js';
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
}) => {
  const { repo, sourcing, quotes } = deps;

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

    // The linked files are exactly the (deduped) ids we just claimed — the create
    // rolls back unless every one was claimed, so there's no need to re-query.
    return toAssemblyProject(
      row,
      {
        bomFileIds: [...new Set(bomFileIds)],
        gerberFileIds: [...new Set(gerberFileIds)],
        pnpFileIds: [...new Set(pnpFileIds)],
      },
      await customerOf(row.id),
    );
  };

  /** Fetch a project the caller's org owns, with its linked files. */
  const getProject = async (orgId: string, id: string): Promise<AssemblyProject> => {
    const row = await repo.findById(orgId, id);
    // A cross-org id is a 404, not a 403 — the endpoint must not confirm that a row
    // it won't return exists.
    if (!row) throw createError(404, 'Project not found');

    const linkedFileIds = await repo.findLinkedFileIds(orgId, id);

    return toAssemblyProject(row, linkedFileIds, await customerOf(row.id));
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
