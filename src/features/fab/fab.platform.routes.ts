import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, loadTargetOrg } from '../../middleware/authorize.js';
import { sourcingController } from '../sourcing/sourcing.controller.js';

/**
 * Fabrication routes for the PLATFORM portal — mounted at
 * /api/v1/platform/organizations/:orgId/fab.
 *
 *   GET  /projects/:projectId/timeline   that project's timeline, as its owner sees it
 *
 * The console's read of a customer's fab project timeline. Access is by platform membership
 * (loadPlatformMembership) and the org comes from the path (loadTargetOrg confirms it exists).
 * `mergeParams` so `:orgId`/`:projectId` reach the controller.
 */
export const platformFabRoutes = Router({ mergeParams: true });

platformFabRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformFabRoutes.get(
  '/projects/:projectId/timeline',
  sourcingController.getTimelineOfKind('pcb_fabrication', 'platform'),
);
