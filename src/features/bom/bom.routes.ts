import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import {
  actForCustomer,
  checkPermission,
  loadMembership,
} from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { bomController } from './bom.controller.js';
import { updateBomSchema } from './bom.schema.js';

/**
 * BOM file routes (mounted at /api/v1/customer/orgs/:orgId/bom-files). Members of the
 * org fetch a BOM file and its parsed JSON, and save their edited BOM back (uploading
 * is done via the generic /uploads/:fileType endpoint).
 *
 *   GET   /:id   -> 200 BomFile  (file details + extracted/updated BOM)
 *   PATCH /:id   { updatedBom }  -> 200 BomFile  (save the client-edited BOM)
 */
export const bomRoutes = Router({ mergeParams: true });
// `actForCustomer`: the admin console reviews a BOM it uploaded for one of its customers.
bomRoutes.use(authenticate, loadMembership, actForCustomer);
bomRoutes.get(
  '/:id',
  checkPermission(PERMISSIONS.BOM_FILE.VIEW),
  bomController.getBomFile,
);
bomRoutes.patch(
  '/:id',
  checkPermission(PERMISSIONS.BOM_FILE.UPDATE),
  validateBody(updateBomSchema),
  bomController.updateBom,
);
