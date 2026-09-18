import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { pnpController } from './pnp.controller.js';
import { updatePnpSchema } from './pnp.schema.js';

/**
 * PNP file routes (mounted at /api/v1/customer/orgs/:orgId/pnp-files). Members of the
 * org fetch a stored centroid's metadata, its parsed/edited placements and a presigned
 * download URL, and save their edited placements back; uploading and deleting are done
 * via the generic /uploads/:fileType endpoint.
 *
 *   GET   /:id                 -> 200 PnpFile  (metadata + extracted/updated placements)
 *   PATCH /:id   { updatedPnp } -> 200 PnpFile  (save the client-edited placements)
 */
export const pnpRoutes = Router({ mergeParams: true });
pnpRoutes.use(authenticate, loadMembership);
pnpRoutes.get(
  '/:id',
  checkPermission(PERMISSIONS.PNP_FILE.VIEW),
  pnpController.getPnpFile,
);
pnpRoutes.patch(
  '/:id',
  checkPermission(PERMISSIONS.PNP_FILE.UPDATE),
  validateBody(updatePnpSchema),
  pnpController.updatePnp,
);
