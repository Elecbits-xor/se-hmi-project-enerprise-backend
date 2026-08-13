import { Router } from 'express';
import { authLookupRoutes } from '../../features/auth/index.js';

/**
 * Composition root for the PORTAL-NEUTRAL routes — the questions a client must ask *before*
 * it can pick a front door, so they can't be answered from inside one and bind no portal.
 * Mounted above the customer/vendor/platform trees (see routes/index.ts).
 *
 * Only email lookup lives here today (features/auth/auth.lookup.routes.ts). Anything that
 * reads `portalOf(req)` belongs on a portal tree, not here. Kept as its own tree — rather
 * than inlined in routes/index.ts — to mirror the portal composition roots, so a route that
 * belongs to no single portal has an obvious home.
 */
export const neutralRoutes = Router();

neutralRoutes.use('/auth', authLookupRoutes);
