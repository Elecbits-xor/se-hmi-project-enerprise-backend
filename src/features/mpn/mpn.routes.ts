import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validateBody } from '../../middleware/validateBody.js';
import { mpnController } from './mpn.controller.js';
import { mpnLookupSchema } from './mpn.schema.js';

/**
 * MPN lookup routes (mounted at /api/v1/mpn). Not org-scoped — this is a lookup
 * against a shared external components catalog, not tenant data — so it needs a
 * valid token but no org membership.
 *
 *   POST /lookup   { mpns: string[] }  -> 200 map of { match, make, description }
 */
export const mpnRoutes = Router();
mpnRoutes.use(authenticate);
mpnRoutes.post('/lookup', validateBody(mpnLookupSchema), mpnController.lookup);
