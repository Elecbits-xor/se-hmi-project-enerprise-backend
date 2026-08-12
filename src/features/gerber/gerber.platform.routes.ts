import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, loadTargetOrg } from '../../middleware/authorize.js';
import { gerberController } from './gerber.controller.js';

/**
 * Gerber file routes for the PLATFORM portal — mounted at
 * /api/v1/platform/organizations/:orgId/gerber-files.
 *
 *   GET /:id   fetch a customer org's Gerber file (metadata + presigned URL)
 *
 * The god-mode counterpart of the customer Gerber routes: same controller/service, but access
 * is by platform membership and the org comes from the path (loadTargetOrg confirms it).
 * `mergeParams` so `:orgId` reaches the controller.
 */
export const platformGerberRoutes = Router({ mergeParams: true });

platformGerberRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformGerberRoutes.get('/:id', gerberController.getGerberFileForOrg);
