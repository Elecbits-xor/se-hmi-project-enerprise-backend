import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { componentSourcingController } from './component-sourcing.controller.js';
import { createProjectSchema } from './component-sourcing.schema.js';

/**
 * Component-sourcing routes (mounted at /api/v1/orgs/:orgId/component-sourcing).
 *
 *   POST /projects   { name }   -> 201 Project
 *
 * Protected: the caller must present a valid Cognito access token, be a member of
 * the org in the path. The middleware chain runs in order —
 * authenticate -> loadMembership -> validateBody -> controller.
 *
 * `mergeParams` so `:orgId` from the parent mount is visible to loadMembership.
 */
export const componentSourcingRoutes = Router({ mergeParams: true });

componentSourcingRoutes.post(
  '/projects',
  authenticate,
  loadMembership,
  validateBody(createProjectSchema),
  componentSourcingController.createProject,
);
