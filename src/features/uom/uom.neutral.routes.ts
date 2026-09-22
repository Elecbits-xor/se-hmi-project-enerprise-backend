import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadOrgMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { uomController } from './uom.controller.js';
import {
  createUomRequestSchema,
  listActiveUomsQuerySchema,
  listUomRequestsQuerySchema,
} from './uom.schema.js';

/**
 * The organization's side of the UOM list, mounted portal-neutrally. Two routers, because they
 * sit at two different mounts:
 *
 *   uomRoutes          /api/v1/uoms
 *     GET  /    the active units — what every organization picks from
 *
 *   uomRequestRoutes   /api/v1/orgs/:orgId/uom-requests
 *     POST /    ask the platform for a unit the list does not have
 *     GET  /    this org's requests and where they stand
 *
 * Neutral because a unit is the same unit from either face, and the list is the same list for
 * every org: nothing here reads `portalOf(req)`. No permission keys either — permissions are
 * granted per face, and these routes have none. Reading the list needs only a signed-in user; a
 * request needs membership in the org it is filed for, through either face (loadOrgMembership).
 * Asking is low-risk by design: staff review every request before anything reaches the list.
 *
 * The writes to the list itself are on the platform tree (uom.platform.routes.ts).
 */
export const uomRoutes = Router();

uomRoutes.use(authenticate);

uomRoutes.get('/', validateQuery(listActiveUomsQuerySchema), uomController.listActive);

// `mergeParams` so `:orgId` from the mount reaches loadOrgMembership.
export const uomRequestRoutes = Router({ mergeParams: true });

uomRequestRoutes.use(authenticate, loadOrgMembership);

uomRequestRoutes.post(
  '/',
  validateBody(createUomRequestSchema),
  uomController.createRequest,
);

uomRequestRoutes.get(
  '/',
  validateQuery(listUomRequestsQuerySchema),
  uomController.listOrgRequests,
);
