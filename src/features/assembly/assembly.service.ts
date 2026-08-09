import createError from 'http-errors';
import { toAssemblyProject } from './assembly.dto.js';
import type { AssemblyRepository } from './assembly.repository.js';
import type { CreateAssemblyProjectInput } from './assembly.schema.js';
import type { AssemblyProject } from './assembly.types.js';

/**
 * Assembly business logic. Factory function + DI (no classes). Row -> response
 * mapping lives in the DTO module; this file is only rules + orchestration.
 */
export const createAssemblyService = (deps: { repo: AssemblyRepository }) => {
  const { repo } = deps;

  /** Create an assembly project for the caller's org and link its files. */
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

    // The linked files are exactly the (deduped) ids we just claimed — the create
    // rolls back unless every one was claimed, so there's no need to re-query.
    return toAssemblyProject(row, {
      bomFileIds: [...new Set(bomFileIds)],
      gerberFileIds: [...new Set(gerberFileIds)],
      pnpFileIds: [...new Set(pnpFileIds)],
    });
  };

  /** Fetch a project the caller's org owns, with its linked files. */
  const getProject = async (orgId: string, id: string): Promise<AssemblyProject> => {
    const row = await repo.findById(orgId, id);
    // A cross-org id is a 404, not a 403 — the endpoint must not confirm that a row
    // it won't return exists.
    if (!row) throw createError(404, 'Project not found');

    const linkedFileIds = await repo.findLinkedFileIds(orgId, id);

    return toAssemblyProject(row, linkedFileIds);
  };

  return { createProject, getProject };
};

export type AssemblyService = ReturnType<typeof createAssemblyService>;
