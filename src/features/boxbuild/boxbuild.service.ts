import createError from "http-errors";
import type { BoxBuildRepository } from "./boxbuild.repository.js";
import type { CreateBoxBuildProjectInput } from "./boxbuild.schema.js";

export const createBoxBuildService = (deps: { repo: BoxBuildRepository }) => {
  const { repo } = deps;

  const createProject = async (
    input: CreateBoxBuildProjectInput,
    ctx: { orgId: string; membershipId: string },
  ) => {
    const row = await repo.create({
      orgId: ctx.orgId,
      createdByMembershipId: ctx.membershipId,
      projectName: input.projectName,
      boardsCount: input.boardsCount,
      totalUnits: input.totalUnits,
      description: input.description,
      industry: input.industry,
      production: input.production,
      preferredPaymentTerms: input.preferredPaymentTerms,
      estimatedTimeline: input.estimatedTimeline,
      referenceLinks: input.referenceLinks,
      contactPerson: input.contactPerson,
      phone: input.phone,
      email: input.email,
      ndaRequired: input.ndaRequired,
    });

    return row;
  };

  const getProject = async (orgId: string, id: string) => {
    const row = await repo.findById(orgId, id);
    if (!row) throw createError(404, "Project not found");
    return row;
  };

  const getProjects = async (orgId: string) => {
    return repo.findAllByOrg(orgId);
  };

  return { createProject, getProject, getProjects };
};

export type BoxBuildService = ReturnType<typeof createBoxBuildService>;
