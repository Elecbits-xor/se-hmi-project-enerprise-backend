import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { pnpController } from './pnp.controller.js';

/**
 * PNP file routes (mounted at /api/v1/orgs/:orgId/pnp-files). Members of the org
 * fetch a stored centroid's metadata and a presigned download URL; uploading and
 * deleting are done via the generic /uploads/:fileType endpoint.
 *
 *   GET /:id  -> 200 PnpFile  (metadata + presigned URL)
 */
export const pnpRoutes = Router({ mergeParams: true });
pnpRoutes.use(authenticate, loadMembership);
pnpRoutes.get('/:id', pnpController.getPnpFile);
