import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { boxbuildFilesController } from './boxbuild.files.controller.js';
import { boxbuildQuotesController } from './boxbuild.quotes.controller.js';
import {
  createBoxBuildQuoteOfferSchema,
  saveBoxBuildQuoteLineSchema,
  setBoxBuildForwardedOfferSchema,
  updateBoxBuildQuoteOfferSchema,
} from './boxbuild.quotes.schema.js';
import { boxbuildReviewsController } from './boxbuild.reviews.controller.js';
import {
  sectionReviewNoteSchema,
  updateChangeRequestSchema,
} from './boxbuild.reviews.schema.js';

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
 * And the requirement REVIEW the quote is priced against — this vendor's own verdict on each of
 * the customer's sections, which is what asks them for a change:
 *
 *   GET    /projects/:projectId/review                                    sections + my verdicts
 *   POST   /projects/:projectId/review/approve-all                        approve every section
 *   POST   /projects/:projectId/review/send-all-back                      send every section back
 *   POST   /projects/:projectId/sections/:sectionId/approve
 *   POST   /projects/:projectId/sections/:sectionId/reject                { note }
 *   POST   /projects/:projectId/sections/:sectionId/request-changes       { note }
 *   POST   /projects/:projectId/sections/:sectionId/reset                 back to under review
 *   PATCH  /projects/:projectId/sections/:sectionId/change-requests/:requestId
 *   DELETE /projects/:projectId/sections/:sectionId/change-requests/:requestId
 *
 * Sections are addressed by `:sectionId` here, not by `(section, boardIndex)` as on the
 * customer's own form: the reviewer is acting on rows it just listed, and using the id keeps one
 * path per action instead of a project-scoped and a per-board copy of each.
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
  checkPermission('boxbuild-quote:view'),
  boxbuildQuotesController.listOffersAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/quotes',
  checkPermission('boxbuild-quote:create'),
  validateBody(createBoxBuildQuoteOfferSchema),
  boxbuildQuotesController.createOfferAsVendor,
);

// Forwarding is the org submitting its quote, so it is an owner's decision. Registered above the
// `:offerId` routes so "selection" can never be matched as an offer id.
vendorBoxbuildRoutes.put(
  '/projects/:projectId/quotes/selection',
  checkPermission('boxbuild-quote:forward', { legacyOwnerOnly: true }),
  validateBody(setBoxBuildForwardedOfferSchema),
  boxbuildQuotesController.setForwardedOfferAsVendor,
);

// No requireOwner on the edits: the service allows the offer's author or an org owner, which a
// route-level role check cannot express.
vendorBoxbuildRoutes.patch(
  '/projects/:projectId/quotes/:offerId',
  checkPermission('boxbuild-quote:update'),
  validateBody(updateBoxBuildQuoteOfferSchema),
  boxbuildQuotesController.updateOfferAsVendor,
);

vendorBoxbuildRoutes.put(
  '/projects/:projectId/quotes/:offerId/lines/:lineKind',
  checkPermission('boxbuild-quote:update'),
  validateBody(saveBoxBuildQuoteLineSchema),
  boxbuildQuotesController.saveLineAsVendor,
);

// A file the customer attached to the requirements, with a presigned download link. Any
// vendor member of the org: the gate is the RFQ share, not a role.
vendorBoxbuildRoutes.get(
  '/projects/:projectId/files/:documentId',
  checkPermission('boxbuild-project:view'),
  boxbuildFilesController.getRequirementFileAsVendor,
);

/**
 * The requirement review. No `requireOwner` on any of it: reviewing a spec is the working half
 * of quoting it, the same as saving a quote line, and the gate that matters is the RFQ share.
 * Forwarding the finished quote — the org's actual commitment — stays owner-only above.
 *
 * The two bulk paths sit under `/review/` and are registered before the `:sectionId` paths, so
 * neither "approve-all" nor "send-all-back" can be matched as a section id.
 */
vendorBoxbuildRoutes.get(
  '/projects/:projectId/review',
  checkPermission('boxbuild-review:view'),
  boxbuildReviewsController.getReviewAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/review/approve-all',
  checkPermission('boxbuild-review:approve'),
  boxbuildReviewsController.approveAllAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/review/send-all-back',
  checkPermission('boxbuild-review:request-changes'),
  boxbuildReviewsController.sendAllBackAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/sections/:sectionId/approve',
  checkPermission('boxbuild-review:approve'),
  boxbuildReviewsController.approveSectionAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/sections/:sectionId/reject',
  checkPermission('boxbuild-review:reject'),
  validateBody(sectionReviewNoteSchema),
  boxbuildReviewsController.rejectSectionAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/sections/:sectionId/request-changes',
  checkPermission('boxbuild-review:request-changes'),
  validateBody(sectionReviewNoteSchema),
  boxbuildReviewsController.requestChangesAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/sections/:sectionId/reset',
  checkPermission('boxbuild-review:reset'),
  boxbuildReviewsController.resetSectionAsVendor,
);

vendorBoxbuildRoutes.patch(
  '/projects/:projectId/sections/:sectionId/change-requests/:requestId',
  checkPermission('boxbuild-review:request-changes'),
  validateBody(updateChangeRequestSchema),
  boxbuildReviewsController.updateChangeRequestAsVendor,
);

vendorBoxbuildRoutes.delete(
  '/projects/:projectId/sections/:sectionId/change-requests/:requestId',
  checkPermission('boxbuild-review:request-changes'),
  boxbuildReviewsController.deleteChangeRequestAsVendor,
);
