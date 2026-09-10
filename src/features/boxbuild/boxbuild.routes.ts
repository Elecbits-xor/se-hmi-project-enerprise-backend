import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { loadMembership } from "../../middleware/authorize.js";
import { validateBody } from "../../middleware/validateBody.js";
import { boxbuildController } from "./boxbuild.controller.js";
import { createBoxBuildProjectSchema } from "./boxbuild.schema.js";

export const boxbuildRoutes = Router({ mergeParams: true });

boxbuildRoutes.use(authenticate, loadMembership);

boxbuildRoutes.post(
  "/projects",
  validateBody(createBoxBuildProjectSchema),
  boxbuildController.createProject,
);

boxbuildRoutes.get("/projects", boxbuildController.getProjects);

boxbuildRoutes.get("/projects/:id", boxbuildController.getProject);
