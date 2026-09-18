import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { assemblyQuotesController } from './assembly.quotes.controller.js';
import {
  addAssemblyQuoteSchema,
  setForwardedOfferSchema,
} from './assembly.quotes.schema.js';

/**
 * Assembly-quote routes for the VENDOR portal — mounted at
 * /api/v1/vendor/orgs/:orgId/assembly.
 *
 *   GET  /projects/:projectId/quotes            list the vendor org's offers (team's + own) + pick
 *   POST /projects/:projectId/quotes            add the caller's quote (offer) to a project
 *   PUT  /projects/:projectId/quotes/selection  set/clear the forwarded offer (admin/owner)
 *   PUT  /projects/:projectId/quotes/:offerId   modify an offer (ONLY its author)
 *
 * `:orgId` is the VENDOR's own org — `loadMembership` (portal='vendor', bound by the vendor
 * tree) confirms the caller is a vendor-member of it, so `req.membership.orgId` is the vendor
 * org. `:projectId` is the customer's assembly project; the customer org is derived from it in
 * the service. `mergeParams` so `:orgId`/`:projectId` reach the controller.
 */
export const vendorAssemblyRoutes = Router({ mergeParams: true });

vendorAssemblyRoutes.use(authenticate, loadMembership);

// Read the org's own offers on a project (any vendor member) — the owner uses it to pick which
// to forward.
vendorAssemblyRoutes.get(
  '/projects/:projectId/quotes',
  checkPermission(PERMISSIONS.ASSEMBLY_QUOTE.VIEW),
  assemblyQuotesController.listOffersAsVendor,
);

vendorAssemblyRoutes.post(
  '/projects/:projectId/quotes',
  checkPermission(PERMISSIONS.ASSEMBLY_QUOTE.CREATE),
  validateBody(addAssemblyQuoteSchema),
  assemblyQuotesController.addOfferAsVendor,
);

// Setting/clearing which offer is forwarded is an org-admin decision — gate to the vendor org's
// admins/owners. `offerId: null` un-forwards.
vendorAssemblyRoutes.put(
  '/projects/:projectId/quotes/selection',
  checkPermission(PERMISSIONS.ASSEMBLY_QUOTE.FORWARD, { legacyOwnerOnly: true }),
  validateBody(setForwardedOfferSchema),
  assemblyQuotesController.setForwardedOfferAsVendor,
);

// Modify an offer — no requireOwner; the service allows ONLY the offer's author (not owners).
// Registered AFTER /quotes/forward so that literal path isn't captured by `:offerId`.
vendorAssemblyRoutes.put(
  '/projects/:projectId/quotes/:offerId',
  checkPermission(PERMISSIONS.ASSEMBLY_QUOTE.UPDATE),
  validateBody(addAssemblyQuoteSchema),
  assemblyQuotesController.updateOfferAsVendor,
);
