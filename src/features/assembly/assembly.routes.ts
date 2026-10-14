import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { sourcingController } from '../sourcing/sourcing.controller.js';
import { assemblyController } from './assembly.controller.js';
import { assemblyQuotesController } from './assembly.quotes.controller.js';
import { setAcceptedQuoteSchema } from './assembly.quotes.schema.js';
import { createAssemblyProjectSchema } from './assembly.schema.js';

/**
 * PCB-assembly routes (mounted at /api/v1/customer/orgs/:orgId/assembly).
 *
 *   POST /projects                             create a project from already-uploaded files
 *   GET  /projects/:id                         fetch one project with its files + stage timeline
 *   GET  /projects/:projectId/quotes           list each org's forwarded quote (compare list)
 *   PUT  /projects/:projectId/quotes/selection accept one forwarded quote / clear it (owner)
 *   GET  /projects/:projectId/timeline         where the project stands, stage by stage
 *
 * Protected: the caller must present a valid Cognito access token and be a member
 * of the org in the path. The chain runs authenticate -> loadMembership ->
 * (validateBody ->) controller. `mergeParams` so `:orgId` from the parent mount is
 * visible to loadMembership.
 */
export const assemblyRoutes = Router({ mergeParams: true });

assemblyRoutes.use(authenticate, loadMembership);

assemblyRoutes.post(
  '/projects',
  checkPermission(PERMISSIONS.ASSEMBLY_PROJECT.CREATE),
  validateBody(createAssemblyProjectSchema),
  assemblyController.createProject,
);

assemblyRoutes.get(
  '/projects/:id',
  checkPermission(PERMISSIONS.ASSEMBLY_PROJECT.VIEW),
  assemblyController.getProject,
);

// Where the project stands, stage by stage — the component-sourcing timeline, whose handler and
// rules it shares (see sourcing.timeline.ts). Behind the project's VIEW permission: the timeline
// is a summary of the project, not a quote.
assemblyRoutes.get(
  '/projects/:projectId/timeline',
  checkPermission(PERMISSIONS.ASSEMBLY_PROJECT.VIEW),
  sourcingController.getTimelineOfKind('pcb_assembly', 'customer'),
);

// The customer's compare list: every quoting org's forwarded quote for the project. Any member
// of the customer org may read it.
assemblyRoutes.get(
  '/projects/:projectId/quotes',
  checkPermission(PERMISSIONS.ASSEMBLY_QUOTE.VIEW),
  assemblyQuotesController.listForwardedOffersForCustomer,
);

// Accept one forwarded quote (or clear with selectionId: null) — owner-only, since it's what
// checkout charges.
assemblyRoutes.put(
  '/projects/:projectId/quotes/selection',
  checkPermission(PERMISSIONS.ASSEMBLY_QUOTE.ACCEPT, { legacyOwnerOnly: true }),
  validateBody(setAcceptedQuoteSchema),
  assemblyQuotesController.setAcceptedQuoteForCustomer,
);
