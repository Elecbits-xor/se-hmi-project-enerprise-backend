import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { uomController } from './uom.controller.js';
import { listActiveUomsQuerySchema } from './uom.schema.js';

/**
 * The organization's side of the UOM list, mounted portal-neutrally at /api/v1/uoms.
 *
 *   GET / the active units — what every organization picks from
 *
 * Neutral because a unit is the same unit from either face, and the list is the same list for
 * every org: nothing here reads `portalOf(req)`. No permission key either — reading it needs only
 * a signed-in user.
 *
 * Asking for a unit the list lacks is not here: it is one endpoint for both platform catalogues,
 * `/orgs/:orgId/catalogue-requests` (features/catalogue-requests). The writes to the list itself
 * are on the platform tree (uom.platform.routes.ts).
 */
export const uomRoutes = Router();

uomRoutes.use(authenticate);

uomRoutes.get('/', validateQuery(listActiveUomsQuerySchema), uomController.listActive);
