import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import {
  loadPlatformMembership,
  loadTargetOrg,
  requireOwner,
} from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { sourcingController } from '../sourcing/sourcing.controller.js';
import { assemblyController } from './assembly.controller.js';
import { assemblyQuotesController } from './assembly.quotes.controller.js';
import {
  addAssemblyQuoteSchema,
  setForwardedOfferSchema,
} from './assembly.quotes.schema.js';
import { createAssemblyProjectSchema } from './assembly.schema.js';

/**
 * Assembly routes for the PLATFORM portal — mounted at
 * /api/v1/platform/organizations/:orgId/assembly.
 *
 *   POST /projects                          create a PCB-assembly project (god-mode)
 *   POST /projects/:projectId/quotes        add the caller's quote (offer) to a project
 *   PUT  /projects/:projectId/quotes/selection  set/clear the forwarded offer (admin/owner)
 *   GET  /projects/:projectId/timeline      that project's timeline, as its owner sees it
 *
 * The admin counterpart of the customer routes: same body schemas and services, but access is
 * by platform membership (loadPlatformMembership), the org comes from the path (loadTargetOrg
 * confirms it exists), and writes are attributed to the acting platform org + member.
 * `mergeParams` so `:orgId`/`:projectId` reach the controllers.
 */
export const platformAssemblyRoutes = Router({ mergeParams: true });

platformAssemblyRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformAssemblyRoutes.post(
  '/projects',
  validateBody(createAssemblyProjectSchema),
  assemblyController.createProjectForOrg,
);

platformAssemblyRoutes.post(
  '/projects/:projectId/quotes',
  validateBody(addAssemblyQuoteSchema),
  assemblyQuotesController.addOffer,
);

// Setting/clearing which offer is forwarded to the client is an org-admin decision, so gate it
// to the platform org's admins/owners (loadPlatformMembership already set the role). `offerId:
// null` un-forwards.
platformAssemblyRoutes.put(
  '/projects/:projectId/quotes/selection',
  requireOwner,
  validateBody(setForwardedOfferSchema),
  assemblyQuotesController.setForwardedOffer,
);

platformAssemblyRoutes.get(
  '/projects/:projectId/timeline',
  sourcingController.getTimelineOfKind('pcb_assembly', 'platform'),
);
