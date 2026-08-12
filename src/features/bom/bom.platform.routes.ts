import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, loadTargetOrg } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { bomController } from './bom.controller.js';
import { updateBomSchema } from './bom.schema.js';

/**
 * BOM file routes for the PLATFORM portal — mounted at
 * /api/v1/platform/organizations/:orgId/bom-files.
 *
 *   GET   /:id   fetch a customer org's BOM file (details + extracted/updated BOM)
 *   PATCH /:id   { updatedBom }  save the edited BOM for that org
 *
 * The god-mode counterpart of the customer BOM routes: same controller/service, but access
 * is by platform membership (loadPlatformMembership) and the org comes from the path, so
 * platform staff can view/edit any org's BOM. `mergeParams` so `:orgId` reaches the
 * controller.
 */
export const platformBomRoutes = Router({ mergeParams: true });

platformBomRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformBomRoutes.get('/:id', bomController.getBomFileForOrg);
platformBomRoutes.patch(
  '/:id',
  validateBody(updateBomSchema),
  bomController.updateBomForOrg,
);
