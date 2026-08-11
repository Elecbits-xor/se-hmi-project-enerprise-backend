import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { assemblyController } from './assembly.controller.js';
import { createAssemblyProjectSchema } from './assembly.schema.js';

/**
 * PCB-assembly routes (mounted at /api/v1/customer/orgs/:orgId/assembly).
 *
 *   POST /projects      create a project from already-uploaded files
 *   GET  /projects/:id  fetch one project with its files and stage timeline
 *
 * Protected: the caller must present a valid Cognito access token and be a member
 * of the org in the path. The chain runs authenticate -> loadMembership ->
 * (validateBody ->) controller. `mergeParams` so `:orgId` from the parent mount is
 * visible to loadMembership.
 */
export const assemblyRoutes = Router({ mergeParams: true });

assemblyRoutes.use(authenticate, loadMembership);

assemblyRoutes.post(
  '/projects',
  validateBody(createAssemblyProjectSchema),
  assemblyController.createProject,
);

assemblyRoutes.get('/projects/:id', assemblyController.getProject);
