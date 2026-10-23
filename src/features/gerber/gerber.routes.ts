import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import {
  actForCustomer,
  checkPermission,
  loadMembership,
} from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { gerberController } from './gerber.controller.js';

/**
 * Gerber file routes (mounted at /api/v1/customer/orgs/:orgId/gerber-files). Members
 * of the org fetch a stored archive's metadata and a presigned download URL; uploading
 * and deleting are done via the generic /uploads/:fileType endpoint.
 *
 *   GET /:id  -> 200 GerberFile  (metadata + presigned URL)
 */
export const gerberRoutes = Router({ mergeParams: true });
// `actForCustomer`: the admin console reads the parse of a Gerber it uploaded for a customer.
gerberRoutes.use(authenticate, loadMembership, actForCustomer);
gerberRoutes.get(
  '/:id',
  checkPermission(PERMISSIONS.GERBER_FILE.VIEW),
  gerberController.getGerberFile,
);
