import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validateBody } from '../../middleware/validateBody.js';
import { mpnController } from './mpn.controller.js';
import { mpnLookupSchema } from './mpn.schema.js';

/**
 * MPN lookup routes (mounted at /api/v1/customer/mpn). Not org-scoped — this is a
 * lookup against a shared external components catalog, not tenant data — so it needs a
 * valid token but no org membership. `loadMembership` must not run here: it resolves
 * `:orgId` from the path, which this route doesn't have, so it 400s every call.
 *
 *   POST /lookup   { items: [{ mpn?, description? }] }
 *                  -> 200 { results: [...] }, one per item, in request order.
 *                     Items with an mpn get an existence check; items without
 *                     get candidate MPNs mined from their description.
 */
export const mpnRoutes = Router();
mpnRoutes.use(authenticate);
mpnRoutes.post('/lookup', validateBody(mpnLookupSchema), mpnController.lookup);
