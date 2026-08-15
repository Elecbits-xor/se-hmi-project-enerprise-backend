import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership, requireRole } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { assemblyQuotesController } from './assembly.quotes.controller.js';
import {
  addAssemblyQuoteSchema,
  forwardAssemblyQuoteSchema,
} from './assembly.quotes.schema.js';

/**
 * Assembly-quote routes for the VENDOR portal — mounted at
 * /api/v1/vendor/orgs/:orgId/assembly.
 *
 *   POST /projects/:projectId/quotes          add the caller's quote (offer) to a project
 *   PUT  /projects/:projectId/quotes/forward  forward one team offer to the client (admin/owner)
 *
 * `:orgId` is the VENDOR's own org — `loadMembership` (portal='vendor', bound by the vendor
 * tree) confirms the caller is a vendor-member of it, so `req.membership.orgId` is the vendor
 * org. `:projectId` is the customer's assembly project; the customer org is derived from it in
 * the service. `mergeParams` so `:orgId`/`:projectId` reach the controller.
 */
export const vendorAssemblyRoutes = Router({ mergeParams: true });

vendorAssemblyRoutes.use(authenticate, loadMembership);

vendorAssemblyRoutes.post(
  '/projects/:projectId/quotes',
  validateBody(addAssemblyQuoteSchema),
  assemblyQuotesController.addOfferAsVendor,
);

// Forwarding a team member's offer is an org-admin decision — gate to the vendor org's
// admins/owners.
vendorAssemblyRoutes.put(
  '/projects/:projectId/quotes/forward',
  requireRole('owner'),
  validateBody(forwardAssemblyQuoteSchema),
  assemblyQuotesController.forwardOfferAsVendor,
);
