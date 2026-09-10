import type { Request, Response } from "express";
import createError from "http-errors";
import { isUuid } from "../../shared/helpers/helpers.js";
import { createBoxBuildRepository } from "./boxbuild.repository.js";
import type { CreateBoxBuildProjectInput } from "./boxbuild.schema.js";
import { createBoxBuildService } from "./boxbuild.service.js";

const service = (req: Request) =>
  createBoxBuildService({
    repo: createBoxBuildRepository(req.db),
  });

export const boxbuildController = {
  createProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, "No organization membership");

    const data: CreateBoxBuildProjectInput = req.body;
    const project = await service(req).createProject(data, {
      orgId: req.membership.orgId,
      membershipId: req.membership.membershipId,
    });

    req.log.info(
      {
        orgId: req.membership.orgId,
        projectId: project.id,
        projectName: project.projectName,
        boardsCount: project.boardsCount,
        totalUnits: project.totalUnits,
      },
      "boxbuild project created",
    );

    res.status(201).json(project);
  },

  getProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, "No organization membership");

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, "Invalid project id");

    res.json(await service(req).getProject(req.membership.orgId, id));
  },

  getProjects: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, "No organization membership");

    res.json(await service(req).getProjects(req.membership.orgId));
  },
};
