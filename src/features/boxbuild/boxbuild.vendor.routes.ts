import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { boxbuildFilesController } from './boxbuild.files.controller.js';
import { boxbuildProductionController } from './boxbuild.production.controller.js';
import {
  attachMediaSchema,
  recordRunSchema,
  registerUnitsSchema,
  stageNoteSchema,
  stageStatusSchema,
  updateProductionSchema,
  updateReworkSchema,
} from './boxbuild.production.schema.js';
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
 * And PRODUCTION, once this vendor is the committed one � reading is open to it from the PO's
 * acceptance, writing only once the order is paid (the service enforces both):
 *
 *   GET    /projects/:projectId/production                          VendorProduction
 *   PATCH  /projects/:projectId/production                          header: priority, dates, hold
 *   POST   /projects/:projectId/production/stages/:stage/start      a batch stage
 *   POST   /projects/:projectId/production/stages/:stage/complete
 *   PUT    /projects/:projectId/production/stages/:stage/status     any status, any order
 *   POST   /projects/:projectId/production/units                    register serials
 *   POST   /projects/:projectId/production/units/:unitId/runs       PASS / FAIL (FAIL opens rework)
 *   PATCH  /projects/:projectId/production/rework/:ticketId
 *   POST   /projects/:projectId/production/media                    attach an uploaded file
 *   DELETE /projects/:projectId/production/media/:mediaId
 *
 * Elecbits' requirement INTAKE — reviewing a customer's draft and raising gap questions on it —
 * is not here: it is gated to the Elecbits org rather than by the RFQ share these routes use, so
 * it has its own router (boxbuild.intake.routes.ts, mounted at /boxbuild/intake).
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
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  boxbuildQuotesController.listOffersAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/quotes',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.CREATE),
  validateBody(createBoxBuildQuoteOfferSchema),
  boxbuildQuotesController.createOfferAsVendor,
);

// Forwarding is the org submitting its quote, so it is an owner's decision. Registered above the
// `:offerId` routes so "selection" can never be matched as an offer id.
vendorBoxbuildRoutes.put(
  '/projects/:projectId/quotes/selection',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.FORWARD, { legacyOwnerOnly: true }),
  validateBody(setBoxBuildForwardedOfferSchema),
  boxbuildQuotesController.setForwardedOfferAsVendor,
);

// No requireOwner on the edits: the service allows the offer's author or an org owner, which a
// route-level role check cannot express.
vendorBoxbuildRoutes.patch(
  '/projects/:projectId/quotes/:offerId',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.UPDATE),
  validateBody(updateBoxBuildQuoteOfferSchema),
  boxbuildQuotesController.updateOfferAsVendor,
);

vendorBoxbuildRoutes.put(
  '/projects/:projectId/quotes/:offerId/lines/:lineKind',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.UPDATE),
  validateBody(saveBoxBuildQuoteLineSchema),
  boxbuildQuotesController.saveLineAsVendor,
);

// A file the customer attached to the requirements, with a presigned download link. Any
// vendor member of the org: the gate is the RFQ share, not a role.
vendorBoxbuildRoutes.get(
  '/projects/:projectId/files/:documentId',
  checkPermission(PERMISSIONS.BOXBUILD_PROJECT.VIEW),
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
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.VIEW),
  boxbuildReviewsController.getReviewAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/review/approve-all',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.APPROVE),
  boxbuildReviewsController.approveAllAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/review/send-all-back',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.REQUEST_CHANGES),
  boxbuildReviewsController.sendAllBackAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/sections/:sectionId/approve',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.APPROVE),
  boxbuildReviewsController.approveSectionAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/sections/:sectionId/reject',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.REJECT),
  validateBody(sectionReviewNoteSchema),
  boxbuildReviewsController.rejectSectionAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/sections/:sectionId/request-changes',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.REQUEST_CHANGES),
  validateBody(sectionReviewNoteSchema),
  boxbuildReviewsController.requestChangesAsVendor,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/sections/:sectionId/reset',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.RESET),
  boxbuildReviewsController.resetSectionAsVendor,
);

vendorBoxbuildRoutes.patch(
  '/projects/:projectId/sections/:sectionId/change-requests/:requestId',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.REQUEST_CHANGES),
  validateBody(updateChangeRequestSchema),
  boxbuildReviewsController.updateChangeRequestAsVendor,
);

vendorBoxbuildRoutes.delete(
  '/projects/:projectId/sections/:sectionId/change-requests/:requestId',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.REQUEST_CHANGES),
  boxbuildReviewsController.deleteChangeRequestAsVendor,
);

vendorBoxbuildRoutes.get(
  '/projects/:projectId/production',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.VIEW),
  boxbuildProductionController.getVendorProduction,
);

vendorBoxbuildRoutes.patch(
  '/projects/:projectId/production',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  validateBody(updateProductionSchema),
  boxbuildProductionController.updateProduction,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/production/stages/:stage/start',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  validateBody(stageNoteSchema),
  boxbuildProductionController.startStage,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/production/stages/:stage/complete',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  validateBody(stageNoteSchema),
  boxbuildProductionController.completeStage,
);

vendorBoxbuildRoutes.put(
  '/projects/:projectId/production/stages/:stage/status',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  validateBody(stageStatusSchema),
  boxbuildProductionController.setStageStatus,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/production/units',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  validateBody(registerUnitsSchema),
  boxbuildProductionController.registerUnits,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/production/units/:unitId/runs',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  validateBody(recordRunSchema),
  boxbuildProductionController.recordRun,
);

vendorBoxbuildRoutes.patch(
  '/projects/:projectId/production/rework/:ticketId',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  validateBody(updateReworkSchema),
  boxbuildProductionController.updateRework,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/production/media',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  validateBody(attachMediaSchema),
  boxbuildProductionController.attachMedia,
);

vendorBoxbuildRoutes.delete(
  '/projects/:projectId/production/media/:mediaId',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  boxbuildProductionController.deleteMedia,
);
