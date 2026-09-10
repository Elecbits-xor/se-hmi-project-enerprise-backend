import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { boxbuildController } from './boxbuild.controller.js';
import {
  createBoxBuildProjectSchema,
  firmwareBoardSelectionSchema,
  submitRequirementsSchema,
} from './boxbuild.schema.js';

/**
 * Box Build routes (mounted at /api/v1/customer/orgs/:orgId/boxbuild).
 *
 * The requirement gathering form saves each of its eight sections independently, and four
 * of the eight are filled once PER BOARD. That gives two save paths rather than one path
 * with an optional `?boardIndex=`: the board is part of the resource's identity, so it
 * belongs in the path, and the split means a scope mistake is caught by the route table
 * instead of by a conditional inside a handler.
 *
 *   PUT  /projects/:projectId/sections/:section                     project-scoped
 *   PUT  /projects/:projectId/boards/:boardIndex/sections/:section  per-board
 *
 * `validateBody` appears only where the body shape is fixed. A section's schema is chosen
 * by `:section`, which no middleware built at mount time can know, so that parse happens
 * in the service — the same reason upload.routes.ts leaves `:fileType` to its controller.
 *
 * These paths deliberately do NOT mirror the legacy Elecbits shape
 * (`PATCH /boxbuild/client/:projectId/:sectionName`): this repo is org-scoped end to end,
 * and a flat customer route would sit outside the tenancy the whole tree is built on.
 */
export const boxbuildRoutes = Router({ mergeParams: true });

boxbuildRoutes.use(authenticate, loadMembership);

boxbuildRoutes.post(
  '/projects',
  validateBody(createBoxBuildProjectSchema),
  boxbuildController.createProject,
);

boxbuildRoutes.get('/projects/:id', boxbuildController.getProject);

boxbuildRoutes.get('/projects/:projectId/sections', boxbuildController.listSections);

// Before the two `/sections/:section` routes below: `firmware-boards` is a fixed segment
// and would otherwise be shadowed by nothing here — but keeping the specific path first
// is what stops a later `/projects/:projectId/:something` from swallowing it.
boxbuildRoutes.put(
  '/projects/:projectId/firmware-boards',
  validateBody(firmwareBoardSelectionSchema),
  boxbuildController.replaceFirmwareBoards,
);

boxbuildRoutes.get(
  '/projects/:projectId/sections/:section',
  boxbuildController.getSection,
);
boxbuildRoutes.put(
  '/projects/:projectId/sections/:section',
  boxbuildController.saveSection,
);

boxbuildRoutes.get(
  '/projects/:projectId/boards/:boardIndex/sections/:section',
  boxbuildController.getBoardSection,
);
boxbuildRoutes.put(
  '/projects/:projectId/boards/:boardIndex/sections/:section',
  boxbuildController.saveBoardSection,
);

boxbuildRoutes.post(
  '/projects/:projectId/submit-requirements',
  validateBody(submitRequirementsSchema),
  boxbuildController.submitRequirements,
);
