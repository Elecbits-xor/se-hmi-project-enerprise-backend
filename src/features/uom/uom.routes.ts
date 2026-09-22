import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { uomController } from './uom.controller.js';
import { createUomSchema, listUomsQuerySchema, updateUomSchema } from './uom.schema.js';

/**
 * Units of measure (mounted at /{portal}/orgs/:orgId/uoms).
 *
 *   POST  /         define a unit; the code is derived from the name
 *   GET   /         list the org's master, with search / category / status filters
 *   GET   /:code    one unit, by its code
 *   PATCH /:code    edit a unit, including retiring it
 *
 * Mounted on BOTH the customer and vendor trees, like facilities and inventory: a reel is a reel
 * whether the org is buying or selling that day, and the table carries no `portal_type`.
 *
 * A unit is addressed by its CODE, not its uuid. The code is what a line elsewhere stores and
 * what a person reads off the screen ('uom-nos'), so it is the identifier a client already has
 * in hand; the uuid is in the response for anyone who wants it but is not a path.
 *
 * There is no DELETE. Every order line, invoice line and stock figure ever written names a unit
 * and has to keep resolving, so `status: 'disabled'` is how a unit leaves the picker — see
 * uom.service.ts.
 *
 * Protected: the caller must present a valid Cognito access token and be a member of the org in
 * the path. `mergeParams` so `:orgId` from the parent mount reaches loadMembership.
 */
export const uomRoutes = Router({ mergeParams: true });

uomRoutes.use(authenticate, loadMembership);

uomRoutes.post(
  '/',
  checkPermission(PERMISSIONS.UOM.CREATE),
  validateBody(createUomSchema),
  uomController.create,
);

uomRoutes.get(
  '/',
  checkPermission(PERMISSIONS.UOM.VIEW),
  validateQuery(listUomsQuerySchema),
  uomController.list,
);

uomRoutes.get('/:code', checkPermission(PERMISSIONS.UOM.VIEW), uomController.get);

uomRoutes.patch(
  '/:code',
  checkPermission(PERMISSIONS.UOM.UPDATE),
  validateBody(updateUomSchema),
  uomController.update,
);
