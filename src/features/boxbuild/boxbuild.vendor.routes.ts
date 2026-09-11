import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership, requireRole } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { boxbuildFilesController } from './boxbuild.files.controller.js';
import { boxbuildQuotesController } from './boxbuild.quotes.controller.js';
import {
  createBoxBuildQuoteOfferSchema,
  saveBoxBuildQuoteLineSchema,
  setBoxBuildForwardedOfferSchema,
  updateBoxBuildQuoteOfferSchema,
} from './boxbuild.quotes.schema.js';

/**
 * Box build quote routes for the VENDOR portal — mounted at /api/v1/vendor/orgs/:orgId/boxbuild.
 *
 *   GET   /projects/:projectId/quotes                             the vendor org's offers, saved
 *                                                                  categories, missing categories
 *                                                                  and forwarded pick
 *   POST  /projects/:projectId/quotes                             create the caller's offer header
 *   PUT   /projects/:projectId/quotes/selection                   forward / withdraw an offer (owner)
 *   PATCH /projects/:projectId/quotes/:offerId                    edit the offer header (author/owner)
 *   PUT   /projects/:projectId/quotes/:offerId/lines/:lineKind    save one category (author/owner)
 *
 * `:orgId` is the vendor's OWN org — `loadMembership` (portal bound to 'vendor' by the tree)
 * confirms the caller is a member of it. `:projectId` is the customer's box build project,
 * reachable only once the customer has shared it with this vendor. `mergeParams` so the params
 * reach the controller.
 */
export const vendorBoxbuildRoutes = Router({ mergeParams: true });

vendorBoxbuildRoutes.use(authenticate, loadMembership);

vendorBoxbuildRoutes.get(
  '/projects/:projectId/quotes',
  boxbuildQuotesController.listOffersAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/quotes',
  validateBody(createBoxBuildQuoteOfferSchema),
  boxbuildQuotesController.createOfferAsVendor,
);

// Forwarding is the org submitting its quote, so it is an owner's decision. Registered above the
// `:offerId` routes so "selection" can never be matched as an offer id.
vendorBoxbuildRoutes.put(
  '/projects/:projectId/quotes/selection',
  requireRole('owner'),
  validateBody(setBoxBuildForwardedOfferSchema),
  boxbuildQuotesController.setForwardedOfferAsVendor,
);

// No requireRole on the edits: the service allows the offer's author or an org owner, which a
// route-level role check cannot express.
vendorBoxbuildRoutes.patch(
  '/projects/:projectId/quotes/:offerId',
  validateBody(updateBoxBuildQuoteOfferSchema),
  boxbuildQuotesController.updateOfferAsVendor,
);

vendorBoxbuildRoutes.put(
  '/projects/:projectId/quotes/:offerId/lines/:lineKind',
  validateBody(saveBoxBuildQuoteLineSchema),
  boxbuildQuotesController.saveLineAsVendor,
);

// A file the customer attached to the requirements, with a presigned download link. Any
// vendor member of the org: the gate is the RFQ share, not a role.
vendorBoxbuildRoutes.get(
  '/projects/:projectId/files/:documentId',
  boxbuildFilesController.getRequirementFileAsVendor,
);
