import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { fabController } from './fab.controller.js';
import { createFabProjectSchema } from './fab.schema.js';

/**
 * PCB-fabrication routes (mounted at /api/v1/customer/orgs/:orgId/fab).
 *
 *   POST /projects      create a project from an uploaded Gerber, and quote it
 *   GET  /projects/:id  fetch one project with its files and current quote
 *
 * Protected: the caller must present a valid Cognito access token and be a member of the
 * org in the path. The chain runs authenticate -> loadMembership -> (validateBody ->)
 * controller. `mergeParams` so `:orgId` from the parent mount is visible to
 * loadMembership.
 */
export const fabRoutes = Router({ mergeParams: true });

fabRoutes.use(authenticate, loadMembership);

fabRoutes.post(
  '/projects',
  validateBody(createFabProjectSchema),
  fabController.createProject,
);

fabRoutes.get('/projects/:id', fabController.getProject);
