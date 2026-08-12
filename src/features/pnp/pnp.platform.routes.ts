import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, loadTargetOrg } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { pnpController } from './pnp.controller.js';
import { updatePnpSchema } from './pnp.schema.js';

/**
 * PNP file routes for the PLATFORM portal — mounted at
 * /api/v1/platform/organizations/:orgId/pnp-files.
 *
 *   GET   /:id                 fetch a customer org's Pick & Place file (metadata + placements)
 *   PATCH /:id   { updatedPnp } save the edited placements for that org
 *
 * The god-mode counterpart of the customer PNP routes: same controller/service, but access is
 * by platform membership and the org comes from the path (loadTargetOrg confirms it).
 * `mergeParams` so `:orgId` reaches the controller.
 */
export const platformPnpRoutes = Router({ mergeParams: true });

platformPnpRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformPnpRoutes.get('/:id', pnpController.getPnpFileForOrg);
platformPnpRoutes.patch(
  '/:id',
  validateBody(updatePnpSchema),
  pnpController.updatePnpForOrg,
);
