import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { componentSourcingController } from './component-sourcing.controller.js';
import { createProjectSchema } from './component-sourcing.schema.js';

/**
 * Component-sourcing routes (mounted at /api/v1/orgs/:orgId/component-sourcing).
 *
 *   POST /projects                       create a project from an uploaded BOM
 *   GET  /projects/:id                   fetch one project
 *   GET  /bom-files/:bomFileId/quotations poll a BOM file's quotations
 *
 * Protected: the caller must present a valid Cognito access token and be a member
 * of the org in the path. The chain runs authenticate -> loadMembership ->
 * (validateBody ->) controller. `mergeParams` so `:orgId` from the parent mount is
 * visible to loadMembership.
 */
export const componentSourcingRoutes = Router({ mergeParams: true });

componentSourcingRoutes.use(authenticate, loadMembership);

componentSourcingRoutes.post(
  '/projects',
  validateBody(createProjectSchema),
  componentSourcingController.createProject,
);

componentSourcingRoutes.get('/projects/:id', componentSourcingController.getProject);

// Poll a BOM file's quotations: progress counts + every line with its per-provider
// offers. The frontend polls this while enrichment runs.
componentSourcingRoutes.get(
  '/bom-files/:bomFileId/quotations',
  componentSourcingController.getQuotations,
);
