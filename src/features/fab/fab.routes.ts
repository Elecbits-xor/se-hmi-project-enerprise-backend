import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import {
  actForCustomer,
  checkPermission,
  loadMembership,
} from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { sourcingController } from '../sourcing/sourcing.controller.js';
import { fabController } from './fab.controller.js';
import { fabQuotesController } from './fab.quote.controller.js';
import { setFabAcceptedQuoteSchema } from './fab.quotes.schema.js';
import { createFabProjectSchema } from './fab.schema.js';

/**
 * PCB-fabrication routes (mounted at /api/v1/customer/orgs/:orgId/fab).
 *
 *   POST /projects                    create a project from an uploaded Gerber, and quote it
 *   GET  /projects/:id                fetch one project with its files
 *   GET  /projects/:projectId/quotes  list each org's forwarded quote (the compare list)
 *   GET  /projects/:projectId/timeline where the project stands, stage by stage
 *
 * Protected: the caller must present a valid Cognito access token and be a member of the
 * org in the path. The chain runs authenticate -> loadMembership -> (validateBody ->)
 * controller. `mergeParams` so `:orgId` from the parent mount is visible to
 * loadMembership.
 */
export const fabRoutes = Router({ mergeParams: true });

fabRoutes.use(authenticate, loadMembership);

fabRoutes.post(
  '/projects',
  // The admin console creates the project for one of its customers.
  actForCustomer,
  checkPermission(PERMISSIONS.FAB_PROJECT.CREATE),
  validateBody(createFabProjectSchema),
  fabController.createProject,
);

fabRoutes.get(
  '/projects/:id',
  checkPermission(PERMISSIONS.FAB_PROJECT.VIEW),
  fabController.getProject,
);

// Where the project stands, stage by stage — the component-sourcing timeline, whose handler and
// rules it shares (see sourcing.timeline.ts). Behind the project's VIEW permission: the timeline
// is a summary of the project, not a quote.
fabRoutes.get(
  '/projects/:projectId/timeline',
  checkPermission(PERMISSIONS.FAB_PROJECT.VIEW),
  sourcingController.getTimelineOfKind('pcb_fabrication', 'customer'),
);

// The customer's compare list: every quoting org's forwarded quote for the project. Any member
// of the customer org may read it.
fabRoutes.get(
  '/projects/:projectId/quotes',
  checkPermission(PERMISSIONS.FAB_QUOTE.VIEW),
  fabQuotesController.listForwardedOffersForCustomer,
);

// Accept one forwarded quote (or clear with selectionId: null) — owner-only, since it's what
// checkout charges.
fabRoutes.put(
  '/projects/:projectId/quotes/selection',
  checkPermission(PERMISSIONS.FAB_QUOTE.ACCEPT, { legacyOwnerOnly: true }),
  validateBody(setFabAcceptedQuoteSchema),
  fabQuotesController.setAcceptedQuoteForCustomer,
);
