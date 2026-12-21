import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import {
  checkPermission,
  loadMembership,
  requireOwner,
} from '../../middleware/authorize.js';
import { receiveFile } from '../../middleware/fileUpload.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import {
  assemblySopJson,
  clientReportJson,
  costingSheetJson,
  sharedProjectGate,
  traceBatchJson,
  vendorRecordJson,
} from './boxbuild.body.js';
import { boxbuildClientQuoteController } from './boxbuild.clientQuote.controller.js';
import {
  boxbuildClientReportController,
  validateClientReportBody,
} from './boxbuild.clientReport.controller.js';
import { CLIENT_QUOTE_WORKBOOK_MAX_BYTES } from './boxbuild.clientQuote.import.js';
import {
  clientQuoteRevisionSchema,
  saveClientQuoteSchema,
} from './boxbuild.clientQuote.schema.js';
import { boxbuildCostingController } from './boxbuild.costing.controller.js';
import {
  checkCostingSheetSchema,
  clientQuotePreviewQuerySchema,
  createCostingSheetSchema,
  reopenCostingSheetSchema,
  sendClientQuoteSchema,
  updateCostingSheetSchema,
} from './boxbuild.costing.schema.js';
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
import { boxbuildSopController } from './boxbuild.sop.controller.js';
import { issueAssemblySopSchema, saveAssemblySopSchema } from './boxbuild.sop.schema.js';
import { boxbuildTraceabilityController } from './boxbuild.traceability.controller.js';
import {
  saveClosureSchema,
  saveTraceCartonsSchema,
  saveTraceSetupSchema,
  saveTraceUnitsSchema,
  traceUnitQuerySchema,
} from './boxbuild.traceability.schema.js';
import {
  boxbuildVendorRecordController,
  validateVendorRecordBody,
} from './boxbuild.vendorRecord.controller.js';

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
 * And the COSTING sheets a quote can be built from — one SKU's workbook each, calculated, checked
 * and then sent to the customer as the org's quote (boxbuild.costing.service.ts):
 *
 *   GET    /projects/:projectId/costing-sheets                          sheets + client quote state
 *   POST   /projects/:projectId/costing-sheets                          new sheet (template / data / copy)
 *   GET    /projects/:projectId/costing-sheets/client-quote/preview     what the customer would see
 *   POST   /projects/:projectId/costing-sheets/client-quote/send        write + forward the quote (owner)
 *   GET    /projects/:projectId/costing-sheets/:sheetId
 *   PUT    /projects/:projectId/costing-sheets/:sheetId                 save (calculation only)
 *   POST   /projects/:projectId/costing-sheets/:sheetId/submit          calculation -> checking
 *   POST   /projects/:projectId/costing-sheets/:sheetId/run-checks      automatic checks, stores nothing
 *   POST   /projects/:projectId/costing-sheets/:sheetId/check           approve / send back
 *   POST   /projects/:projectId/costing-sheets/:sheetId/reopen          back to calculation, revision + 1
 *   DELETE /projects/:projectId/costing-sheets/:sheetId                 calculation and never sent only
 *
 * And the ASSEMBLY SOP — the org's manufacturing SOP for the project, one per vendor org: a working
 * copy saved whole, and the copy issued to the customer (boxbuild.sop.service.ts):
 *
 *   GET    /projects/:projectId/assembly-sop             { sop } — the working copy, or null
 *   PUT    /projects/:projectId/assembly-sop             save it whole (create or replace)
 *   DELETE /projects/:projectId/assembly-sop             never while issued
 *   POST   /projects/:projectId/assembly-sop/issue       { expectedRevision? } — issue it (owner)
 *   POST   /projects/:projectId/assembly-sop/withdraw    take the issued copy back (owner)
 *
 * And the CLIENT QUOTE — the "For Customer" table of the org's costing workbook, one per vendor
 * org: a working copy saved whole, approved, then published to the customer
 * (boxbuild.clientQuote.service.ts):
 *
 *   GET    /projects/:projectId/client-quote             { quote } — the working copy, or null
 *   PUT    /projects/:projectId/client-quote             save it whole (create or replace), as draft
 *   DELETE /projects/:projectId/client-quote             never while published
 *   POST   /projects/:projectId/client-quote/import      multipart `file` (.xlsx) — parse, store nothing
 *   POST   /projects/:projectId/client-quote/approve     { expectedRevision } — approve that revision
 *   POST   /projects/:projectId/client-quote/publish     { expectedRevision } — publish it (owner)
 *   POST   /projects/:projectId/client-quote/withdraw    take the published copy back (owner)
 *
 * And the CLIENT REPORTS shared beside it — the BOM analysis, the VA/VE proposal, the costing,
 * the market benchmark and the project timeline, one of each kind per vendor org, published on
 * save (boxbuild.clientReport.service.ts):
 *
 *   GET    /projects/:projectId/client-reports           { reports } — published or withdrawn
 *   PUT    /projects/:projectId/client-reports/:kind     save it whole and publish it (owner)
 *   DELETE /projects/:projectId/client-reports/:kind     withdraw it (owner)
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
 * And the requirement FILES the customer attached to the sections, reached through the RFQ share
 * rather than through document shares (boxbuild.files.service.ts):
 *
 *   GET    /projects/:projectId/files                   every file the sections name, as I read them
 *   GET    /projects/:projectId/files/:documentId       one of them, with a presigned download link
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
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.FORWARD),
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

/**
 * Costing sheets. Reading and the automatic-check preview are `view`; building, saving and
 * checking a sheet are `update` (the checker may be anyone with quote rights, the preparer
 * included); sending is the org forwarding its quote, so it carries the same owner-only gate as
 * the forward above. The `client-quote/...` paths are registered above the `:sheetId` paths so
 * "client-quote" can never be matched as a sheet id.
 */
vendorBoxbuildRoutes.get(
  '/projects/:projectId/costing-sheets',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  boxbuildCostingController.listSheets,
);

// Create and save carry a whole costed BOM, so they are parsed here with the larger costing
// limit — after authentication, membership, the permission check and the RFQ-share gate — and
// a malformed sheet is answered with its problems listed (boxbuild.body.ts).
vendorBoxbuildRoutes.post(
  '/projects/:projectId/costing-sheets',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.CREATE),
  sharedProjectGate,
  costingSheetJson,
  validateBody(createCostingSheetSchema, { maxIssues: 50 }),
  boxbuildCostingController.createSheet,
);

vendorBoxbuildRoutes.get(
  '/projects/:projectId/costing-sheets/client-quote/preview',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  validateQuery(clientQuotePreviewQuerySchema),
  boxbuildCostingController.previewClientQuote,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/costing-sheets/client-quote/send',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.FORWARD),
  validateBody(sendClientQuoteSchema),
  boxbuildCostingController.sendClientQuote,
);

vendorBoxbuildRoutes.get(
  '/projects/:projectId/costing-sheets/:sheetId',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  boxbuildCostingController.getSheet,
);

vendorBoxbuildRoutes.put(
  '/projects/:projectId/costing-sheets/:sheetId',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.UPDATE),
  sharedProjectGate,
  costingSheetJson,
  validateBody(updateCostingSheetSchema, { maxIssues: 50 }),
  boxbuildCostingController.saveSheet,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/costing-sheets/:sheetId/submit',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.UPDATE),
  boxbuildCostingController.submitSheet,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/costing-sheets/:sheetId/run-checks',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  boxbuildCostingController.runChecks,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/costing-sheets/:sheetId/check',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.UPDATE),
  validateBody(checkCostingSheetSchema),
  boxbuildCostingController.checkSheet,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/costing-sheets/:sheetId/reopen',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.UPDATE),
  validateBody(reopenCostingSheetSchema),
  boxbuildCostingController.reopenSheet,
);

vendorBoxbuildRoutes.delete(
  '/projects/:projectId/costing-sheets/:sheetId',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.UPDATE),
  boxbuildCostingController.deleteSheet,
);

/**
 * The assembly SOP. Reading is `view`; saving and deleting the working copy are `update`, as
 * building a quote is. Issuing and withdrawing put a document in front of the customer, so they
 * carry the same owner-only gate as forwarding a quote. `/issue` and `/withdraw` are fixed
 * segments under a path with no id in it, so nothing here can shadow them.
 */
vendorBoxbuildRoutes.get(
  '/projects/:projectId/assembly-sop',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  boxbuildSopController.getSop,
);

// A whole SOP with its photos inline, so it is parsed here with its own larger limit — after
// authentication, membership, the permission check and the RFQ-share gate (boxbuild.body.ts).
// A malformed document is answered with its problems listed in `details.issues`.
vendorBoxbuildRoutes.put(
  '/projects/:projectId/assembly-sop',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.UPDATE),
  sharedProjectGate,
  assemblySopJson,
  validateBody(saveAssemblySopSchema, { maxIssues: 50 }),
  boxbuildSopController.saveSop,
);

vendorBoxbuildRoutes.delete(
  '/projects/:projectId/assembly-sop',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.UPDATE),
  boxbuildSopController.deleteSop,
);

// The body is optional: `{ expectedRevision }` names the revision the owner reviewed.
vendorBoxbuildRoutes.post(
  '/projects/:projectId/assembly-sop/issue',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.FORWARD),
  validateBody(issueAssemblySopSchema),
  boxbuildSopController.issueSop,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/assembly-sop/withdraw',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.FORWARD),
  boxbuildSopController.withdrawSop,
);

/**
 * The client quote. Reading is `view`; importing, saving, approving and deleting the working copy
 * are `update`, as building a quote is. Publishing and withdrawing put prices in front of the
 * customer, so they carry the same owner-only gate as forwarding a quote. The document is small,
 * so the save is read by the global JSON parser. The action paths are fixed segments under a path
 * with no id in it, so nothing here can shadow them.
 */
vendorBoxbuildRoutes.get(
  '/projects/:projectId/client-quote',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  boxbuildClientQuoteController.getQuote,
);

vendorBoxbuildRoutes.put(
  '/projects/:projectId/client-quote',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.UPDATE),
  validateBody(saveClientQuoteSchema, { maxIssues: 50 }),
  boxbuildClientQuoteController.saveQuote,
);

vendorBoxbuildRoutes.delete(
  '/projects/:projectId/client-quote',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.UPDATE),
  boxbuildClientQuoteController.deleteQuote,
);

// The workbook is buffered only after authentication, membership, the permission check and the
// RFQ-share gate, so nobody without a live share can make the server hold or unpack one.
vendorBoxbuildRoutes.post(
  '/projects/:projectId/client-quote/import',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.UPDATE),
  sharedProjectGate,
  receiveFile('file', CLIENT_QUOTE_WORKBOOK_MAX_BYTES),
  boxbuildClientQuoteController.importQuote,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/client-quote/approve',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.UPDATE),
  validateBody(clientQuoteRevisionSchema),
  boxbuildClientQuoteController.approveQuote,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/client-quote/publish',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.FORWARD),
  validateBody(clientQuoteRevisionSchema),
  boxbuildClientQuoteController.publishQuote,
);

vendorBoxbuildRoutes.post(
  '/projects/:projectId/client-quote/withdraw',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.FORWARD),
  boxbuildClientQuoteController.withdrawQuote,
);

/**
 * The client reports. Reading is `view`; saving publishes, so saving and withdrawing carry the
 * client quote publish's owner-only gate. Every route runs the RFQ-share gate before anything
 * else; the save is parsed here with its own larger limit after it (boxbuild.body.ts), and its
 * document validated against the schema of its `:kind`.
 */
vendorBoxbuildRoutes.get(
  '/projects/:projectId/client-reports',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  sharedProjectGate,
  boxbuildClientReportController.listReports,
);

vendorBoxbuildRoutes.put(
  '/projects/:projectId/client-reports/:kind',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.FORWARD),
  sharedProjectGate,
  clientReportJson,
  validateClientReportBody,
  boxbuildClientReportController.saveReport,
);

vendorBoxbuildRoutes.delete(
  '/projects/:projectId/client-reports/:kind',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.FORWARD),
  sharedProjectGate,
  boxbuildClientReportController.withdrawReport,
);

/**
 * The vendor's own records of a build it made — its sourcing, with suppliers and prices, and its
 * document index. Commercial, so they carry the quote permissions: reading is `view`, saving the
 * client quote publish's `forward`. There is no customer route to them. The save is parsed here,
 * after the gates, with its own larger limit (boxbuild.body.ts).
 */
vendorBoxbuildRoutes.get(
  '/projects/:projectId/vendor-records/:kind',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  sharedProjectGate,
  boxbuildVendorRecordController.getRecord,
);

vendorBoxbuildRoutes.put(
  '/projects/:projectId/vendor-records/:kind',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.FORWARD),
  sharedProjectGate,
  vendorRecordJson,
  validateVendorRecordBody,
  boxbuildVendorRecordController.saveRecord,
);

// The files the customer attached to the requirements: the list, then one of them with a
// presigned download link. Any vendor member of the org: the gate is the RFQ share, not a role.
vendorBoxbuildRoutes.get(
  '/projects/:projectId/files',
  checkPermission(PERMISSIONS.BOXBUILD_PROJECT.VIEW),
  boxbuildFilesController.listRequirementFilesAsVendor,
);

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

/**
 * The per-unit trace of a build, written in batches by the vendor that built it, with the
 * production permissions. Every route runs the RFQ-share gate first; the carton and unit batches
 * are parsed here, after it, with their own larger limit (boxbuild.body.ts).
 */
vendorBoxbuildRoutes.put(
  '/projects/:projectId/traceability/setup',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  sharedProjectGate,
  validateBody(saveTraceSetupSchema),
  boxbuildTraceabilityController.saveSetup,
);

vendorBoxbuildRoutes.put(
  '/projects/:projectId/traceability/cartons',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  sharedProjectGate,
  traceBatchJson,
  validateBody(saveTraceCartonsSchema, { maxIssues: 50 }),
  boxbuildTraceabilityController.saveCartons,
);

vendorBoxbuildRoutes.put(
  '/projects/:projectId/traceability/units',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  sharedProjectGate,
  traceBatchJson,
  validateBody(saveTraceUnitsSchema, { maxIssues: 50 }),
  boxbuildTraceabilityController.saveUnits,
);

vendorBoxbuildRoutes.get(
  '/projects/:projectId/traceability/summary',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.VIEW),
  sharedProjectGate,
  boxbuildTraceabilityController.vendorSummary,
);

vendorBoxbuildRoutes.get(
  '/projects/:projectId/traceability/units',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.VIEW),
  sharedProjectGate,
  validateQuery(traceUnitQuerySchema),
  boxbuildTraceabilityController.vendorUnits,
);

vendorBoxbuildRoutes.get(
  '/projects/:projectId/traceability/units/:imei',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.VIEW),
  sharedProjectGate,
  boxbuildTraceabilityController.vendorUnit,
);

// Closing a project as built offline ends it for the customer too, so it is an owner's call.
vendorBoxbuildRoutes.put(
  '/projects/:projectId/closure',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  requireOwner,
  sharedProjectGate,
  validateBody(saveClosureSchema),
  boxbuildTraceabilityController.saveClosure,
);

vendorBoxbuildRoutes.delete(
  '/projects/:projectId/closure',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.UPDATE),
  requireOwner,
  sharedProjectGate,
  boxbuildTraceabilityController.withdrawClosure,
);
