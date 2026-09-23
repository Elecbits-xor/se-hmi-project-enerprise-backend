import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { packagingController } from './packaging.controller.js';
import { listActivePackagingsQuerySchema } from './packaging.schema.js';

/**
 * The organization's side of the packaging list, mounted portal-neutrally at /api/v1/packagings.
 *
 *   GET / the active forms — what every organization picks from
 *
 * Neutral because a reel is a reel from either face, and the list is the same list for every org:
 * nothing here reads `portalOf(req)`. No permission key either — reading it needs only a signed-in
 * user, exactly like the units list beside it.
 *
 * Read-only. Unlike units, an organization cannot even REQUEST a packaging: the set is small and
 * closed (reel, tray, tube, bag, box, strip), so a form that is genuinely missing is added by the
 * platform. If asking ever becomes common, the unit request flow is the pattern to copy.
 *
 * The writes are on the platform tree (packaging.platform.routes.ts).
 */
export const packagingRoutes = Router();

packagingRoutes.use(authenticate);

packagingRoutes.get(
  '/',
  validateQuery(listActivePackagingsQuerySchema),
  packagingController.listActive,
);
