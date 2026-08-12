import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, loadTargetOrg } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { componentSourcingController } from './component-sourcing.controller.js';
import { createProjectSchema } from './component-sourcing.schema.js';

/**
 * Component-sourcing routes for the PLATFORM portal — mounted at
 * /api/v1/platform/organizations/:orgId/component-sourcing.
 *
 *   POST /projects   create a CS project FOR the customer org named in the path (god-mode)
 *
 * The admin counterpart of the customer create (component-sourcing.routes.ts): same body
 * schema and service, but access is by platform membership (loadPlatformMembership) and the
 * project is created for the org in the path, attributed to the acting admin. `mergeParams`
 * so the `:orgId` from the platform mount reaches the controller.
 */
export const platformComponentSourcingRoutes = Router({ mergeParams: true });

platformComponentSourcingRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformComponentSourcingRoutes.post(
  '/projects',
  validateBody(createProjectSchema),
  componentSourcingController.createProjectForOrg,
);
