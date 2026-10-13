import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, loadTargetOrg } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { sourcingController } from './sourcing.controller.js';
import { createProjectSchema } from './sourcing.schema.js';

/**
 * Component-sourcing routes for the PLATFORM portal — mounted at
 * /api/v1/platform/organizations/:orgId/component-sourcing.
 *
 *   POST /projects                       create a CS project FOR the customer org named in the path (god-mode)
 *   GET  /projects/:projectId/timeline   that project's timeline, as its owner sees it
 *
 * The admin counterpart of the customer create (sourcing.routes.ts): same body
 * schema and service, but access is by platform membership (loadPlatformMembership) and the
 * project is created for the org in the path, attributed to the acting admin. `mergeParams`
 * so the `:orgId` from the platform mount reaches the controller.
 */
export const platformSourcingRoutes = Router({ mergeParams: true });

platformSourcingRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformSourcingRoutes.post(
  '/projects',
  validateBody(createProjectSchema),
  sourcingController.createProjectForOrg,
);

platformSourcingRoutes.get(
  '/projects/:projectId/timeline',
  sourcingController.getTimelineForOrg,
);
