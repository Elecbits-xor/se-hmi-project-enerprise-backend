import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { csVendorQuotesController } from './component-sourcing.vendor-quotes.controller.js';
import {
  addCsQuotesSchema,
  setCsForwardedOffersSchema,
  updateCsQuoteSchema,
} from './component-sourcing.vendor-quotes.schema.js';

/**
 * Component-sourcing quote routes for the VENDOR portal — mounted at
 * /api/v1/vendor/orgs/:orgId/component-sourcing.
 *
 *   GET  /projects/:projectId/quotes            the vendor org's quoting grid (its own offers)
 *   POST /projects/:projectId/quotes            bulk add/revise the caller's prices
 *   PUT  /projects/:projectId/quotes/selection  bulk forward / withdraw (owner)
 *   PUT  /projects/:projectId/quotes/:offerId   modify one offer (author or owner)
 *
 * `:orgId` is the VENDOR's own org — `loadMembership` (portal='vendor', bound by the vendor tree)
 * confirms the caller is a vendor-member of it, so `req.membership.orgId` is the vendor org.
 * `:projectId` is the customer's CS project; the customer org is derived from it by the RFQ gate
 * in the service. `mergeParams` so `:orgId`/`:projectId` reach the controller.
 */
export const vendorComponentSourcingRoutes = Router({ mergeParams: true });

vendorComponentSourcingRoutes.use(authenticate, loadMembership);

vendorComponentSourcingRoutes.get(
  '/projects/:projectId/quotes',
  checkPermission(PERMISSIONS.SOURCING_QUOTE.VIEW),
  csVendorQuotesController.listQuotesAsVendor,
);

vendorComponentSourcingRoutes.post(
  '/projects/:projectId/quotes',
  checkPermission(PERMISSIONS.SOURCING_QUOTE.CREATE),
  validateBody(addCsQuotesSchema),
  csVendorQuotesController.addQuotesAsVendor,
);

// What the customer sees is an org decision, not an individual quoter's — gate to owner.
// Registered BEFORE /quotes/:offerId so the literal isn't captured as an offer id.
vendorComponentSourcingRoutes.put(
  '/projects/:projectId/quotes/selection',
  checkPermission(PERMISSIONS.SOURCING_QUOTE.FORWARD, { legacyOwnerOnly: true }),
  validateBody(setCsForwardedOffersSchema),
  csVendorQuotesController.setForwardedOffersAsVendor,
);

// Modify one offer — no requireOwner; the service allows the author, or an org owner.
vendorComponentSourcingRoutes.put(
  '/projects/:projectId/quotes/:offerId',
  checkPermission(PERMISSIONS.SOURCING_QUOTE.UPDATE),
  validateBody(updateCsQuoteSchema),
  csVendorQuotesController.updateQuoteAsVendor,
);
