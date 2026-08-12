import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, loadTargetOrg } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { assemblyController } from './assembly.controller.js';
import { createAssemblyProjectSchema } from './assembly.schema.js';

/**
 * Assembly routes for the PLATFORM portal — mounted at
 * /api/v1/platform/organizations/:orgId/assembly.
 *
 *   POST /projects   create a PCB-assembly project FOR the customer org in the path (god-mode)
 *
 * The admin counterpart of the customer create (assembly.routes.ts): same body schema and
 * service, but access is by platform membership (loadPlatformMembership), the org comes from
 * the path (loadTargetOrg confirms it exists), and the project is attributed to the acting
 * admin. `mergeParams` so the `:orgId` from the platform mount reaches the controller.
 */
export const platformAssemblyRoutes = Router({ mergeParams: true });

platformAssemblyRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformAssemblyRoutes.post(
  '/projects',
  validateBody(createAssemblyProjectSchema),
  assemblyController.createProjectForOrg,
);
