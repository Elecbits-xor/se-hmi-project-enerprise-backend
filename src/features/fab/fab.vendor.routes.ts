import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { fabQuotesController } from './fab.quote.controller.js';
import { addFabQuoteSchema, setFabForwardedOfferSchema } from './fab.quotes.schema.js';

/**
 * Fab-quote routes for the VENDOR portal — mounted at /api/v1/vendor/orgs/:orgId/fab.
 *
 *   GET  /projects/:projectId/quotes            list the vendor org's offers (team's + own) + pick
 *   POST /projects/:projectId/quotes            add the caller's quote (offer) to a project
 *   POST /projects/:projectId/quotes/refresh    re-fetch the providers' prices (platform only)
 *   PUT  /projects/:projectId/quotes/selection  set/clear the forwarded offer (admin/owner)
 *   PUT  /projects/:projectId/quotes/:offerId   modify an offer (ONLY its author)
 *
 * `:orgId` is the VENDOR's own org — `loadMembership` (portal='vendor', bound by the vendor
 * tree) confirms the caller is a vendor-member of it, so `req.membership.orgId` is the vendor
 * org. `:projectId` is the customer's fab project; the customer org is derived from it in the
 * service. `mergeParams` so `:orgId`/`:projectId` reach the controller.
 */
export const vendorFabRoutes = Router({ mergeParams: true });

vendorFabRoutes.use(authenticate, loadMembership);

// Read the org's own offers on a project (any vendor member) — the owner uses it to pick which
// to forward.
vendorFabRoutes.get(
  '/projects/:projectId/quotes',
  checkPermission(PERMISSIONS.FAB_QUOTE.VIEW),
  fabQuotesController.listOffersAsVendor,
);

vendorFabRoutes.post(
  '/projects/:projectId/quotes',
  checkPermission(PERMISSIONS.FAB_QUOTE.CREATE),
  validateBody(addFabQuoteSchema),
  fabQuotesController.addOfferAsVendor,
);

// Re-fetch the external providers' prices. Registered BEFORE /quotes/:offerId so the literal
// path isn't captured by it. Gated on CREATE rather than a permission of its own: it produces
// offers, and the service refuses anyone but the platform vendor regardless.
vendorFabRoutes.post(
  '/projects/:projectId/quotes/refresh',
  checkPermission(PERMISSIONS.FAB_QUOTE.CREATE),
  fabQuotesController.refreshProviderQuotesAsVendor,
);

// Setting/clearing which offer is forwarded is an org-admin decision — gate to owner. `offerId:
// null` un-forwards. Registered BEFORE /quotes/:offerId so the literal isn't captured.
vendorFabRoutes.put(
  '/projects/:projectId/quotes/selection',
  checkPermission(PERMISSIONS.FAB_QUOTE.FORWARD, { legacyOwnerOnly: true }),
  validateBody(setFabForwardedOfferSchema),
  fabQuotesController.setForwardedOfferAsVendor,
);

// Modify an offer — no requireOwner; the service allows ONLY the offer's author (not owners).
vendorFabRoutes.put(
  '/projects/:projectId/quotes/:offerId',
  checkPermission(PERMISSIONS.FAB_QUOTE.UPDATE),
  validateBody(addFabQuoteSchema),
  fabQuotesController.updateOfferAsVendor,
);
