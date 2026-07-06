import createError from 'http-errors';
import { toProject } from './component-sourcing.dto.js';
import type { ComponentSourcingRepository } from './component-sourcing.repository.js';
import type { CreateProjectInput } from './component-sourcing.schema.js';
import type { Project } from './component-sourcing.types.js';

/**
 * Component-sourcing business logic. Factory function + DI (no classes). Row ->
 * response mapping lives in the DTO module; this file is only rules + orchestration.
 */
export const createComponentSourcingService = (deps: {
  repo: ComponentSourcingRepository;
}) => {
  const { repo } = deps;

  /** Create a project for the caller's org and link it to the given BOMs. */
  const createProject = async (
    input: CreateProjectInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Project> => {
    const { bomFileIds, ...project } = input;
    const row = await repo.createWithBoms(
      {
        orgId: ctx.orgId,
        createdByMembershipId: ctx.membershipId,
        name: project.name,
        boardsCount: project.boardsCount,
        description: project.description,
        preferredPaymentTerms: project.preferredPaymentTerms,
        certification: project.certification,
        production: project.production,
        alternate: project.alternate,
      },
      bomFileIds,
    );
    return toProject(row);
  };

  /** Fetch a single project the caller's org owns. */
  const getProject = async (orgId: string, id: string): Promise<Project> => {
    const row = await repo.findById(orgId, id);
    if (!row) throw createError(404, 'Project not found');
    return toProject(row);
  };

  return { createProject, getProject };
};

export type ComponentSourcingService = ReturnType<typeof createComponentSourcingService>;
