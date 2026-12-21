import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { boxbuildClientQuoteController } from './boxbuild.clientQuote.controller.js';
import { boxbuildClientReportController } from './boxbuild.clientReport.controller.js';
import { boxbuildController } from './boxbuild.controller.js';
import { boxbuildProductionController } from './boxbuild.production.controller.js';
import { boxbuildQueriesController } from './boxbuild.queries.controller.js';
import {
  answerRequirementQuerySchema,
  sectionFileRemoveSchema,
  sectionFilesAttachSchema,
  slotNoteSchema,
} from './boxbuild.queries.schema.js';
import { saveClientQuoteFeedbackSchema } from './boxbuild.clientQuote.schema.js';
import { boxbuildQuotesController } from './boxbuild.quotes.controller.js';
import { setBoxBuildAcceptedQuoteSchema } from './boxbuild.quotes.schema.js';
import { boxbuildReviewsController } from './boxbuild.reviews.controller.js';
import { boxbuildSopController } from './boxbuild.sop.controller.js';
import { boxbuildTraceabilityController } from './boxbuild.traceability.controller.js';
import { traceUnitQuerySchema } from './boxbuild.traceability.schema.js';
import {
  addSourcingSectionSchema,
  createBoxBuildProjectSchema,
  engagementModeSchema,
  firmwareBoardSelectionSchema,
  submitRequirementsSchema,
  vendorSpecSaveSchema,
} from './boxbuild.schema.js';

/**
 * Box Build routes (mounted at /api/v1/customer/orgs/:orgId/boxbuild).
 *
 * Quotes, once vendors have forwarded them:
 *
 *   GET  /projects/:projectId/quotes            every vendor org's forwarded quote (any member)
 *   PUT  /projects/:projectId/quotes/selection  accept one forwarded quote / clear it (owner)
 *
 * The assembly SOPs vendors have issued for the project — the issued copies only, never a
 * vendor's working copy:
 *
 *   GET  /projects/:projectId/assembly-sops
 *
 * And the client quotes vendors have published for the project — the published copies only,
 * never a vendor's working copy — with the org's feedback on each, which it saves per quote:
 *
 *   GET  /projects/:projectId/client-quotes
 *   GET  /projects/:projectId/client-quotes/:quoteId/revisions/:revisionNo   one from its history
 *   PUT  /projects/:projectId/client-quotes/:quoteId/feedback   { rows, expectedVersion }
 *
 * And the reports vendors have published beside their client quotes (BOM analysis, VA/VE,
 * costing, market benchmark, project timeline):
 *
 *   GET  /projects/:projectId/client-reports
 *
 * And the dashboard every tab of the project renders from � phase, stations, units, rework,
 * media, the accepted quote and the payment milestones � read-only on this side:
 *
 *   GET  /projects/:projectId/dashboard
 *
 * The requirement gathering form saves each of its eight sections independently, and three
 * of the eight are filled once PER BOARD. That gives two save paths rather than one path
 * with an optional `?boardIndex=`: the board is part of the resource's identity, so it
 * belongs in the path, and the split means a scope mistake is caught by the route table
 * instead of by a conditional inside a handler.
 *
 *   PATCH  /projects/:projectId/sections/:section                     project-scoped
 *   PATCH  /projects/:projectId/boards/:boardIndex/sections/:section  per-board
 *
 * After submission both saves refuse (the original spec is frozen). A customer answers a vendor's
 * change request with that vendor's own copy of the section, one vendor per call:
 *
 *   PATCH  /projects/:projectId/sections/:section/vendor-specs
 *   PATCH  /projects/:projectId/boards/:boardIndex/sections/:section/vendor-specs
 *
 * PATCH rather than PUT on both: the resource the caller is building is the project's
 * requirement set, and one save fills in a named part of it. The part itself is still
 * written whole — a section's payload replaces the stored one rather than merging into
 * it, because the form posts the whole section on "Mark as Complete" — but no single
 * request ever carries a complete representation of what sits at the project, so PUT
 * would promise a wholesale replace this endpoint does not do.
 *
 * A saved section's file slots can also be filled from the requirement checklist, without the
 * form: the body names one whitelisted slot (`files.drillFiles`, `bomSets.0.electronicBomFiles`)
 * and the files, and the server merges them into the stored payload and saves it through the
 * form's own path. Never a whole payload from the client. Draft only, like the saves above:
 *
 *   POST   /projects/:projectId/sections/:section/files                       { path, files }
 *   POST   /projects/:projectId/sections/:section/files/remove                { path, documentId }
 *   POST   /projects/:projectId/boards/:boardIndex/sections/:section/files    (per-board twins)
 *   POST   /projects/:projectId/boards/:boardIndex/sections/:section/files/remove
 *
 * And the requirement QUERIES — Elecbits' gap questions about the files, and the notes a customer
 * leaves on a slot instead of a file (Elecbits raises and settles them on its intake tree):
 *
 *   GET    /projects/:projectId/queries                     every question and note
 *   POST   /projects/:projectId/queries/:queryId/answer     { text?, files? }
 *   PUT    /projects/:projectId/slot-notes                  upsert the note on one slot
 *   DELETE /projects/:projectId/slot-notes/:queryId
 *
 * POST for the remove rather than DELETE with a body: a DELETE body is ignored by enough proxies
 * and clients that the document id has to travel somewhere they cannot drop it.
 *
 * Component Sourcing is project-scoped: one form covers every board, and the BOM files
 * travel in that payload as `bomSets` (one electronics + electro-mechanical pair, with a
 * plus-button adding another pair when a board has its own). There is no separate BOM
 * path — saving that section writes the pairs onto the project row in the same
 * transaction.
 *
 * `firmware` is the one opt-in section, and the boards it is opted in for are chosen
 * from a picker the server assembles: GET /projects/:projectId/firmware-boards names
 * each board by the Gerber its fabrication form carries, because "Board 1..4" alone is
 * not something a customer can answer. The PUT beside it saves what they picked.
 *
 * `validateBody` appears only where the body shape is fixed. A section's schema is chosen
 * by `:section`, which no middleware built at mount time can know, so that parse happens
 * in the service — the same reason upload.routes.ts leaves `:fileType` to its controller.
 *
 * These paths deliberately do NOT mirror the legacy Elecbits shape
 * (`PATCH /boxbuild/client/:projectId/:sectionName`): this repo is org-scoped end to end,
 * and a flat customer route would sit outside the tenancy the whole tree is built on.
 */
export const boxbuildRoutes = Router({ mergeParams: true });

boxbuildRoutes.use(authenticate, loadMembership);

boxbuildRoutes.post(
  '/projects',
  checkPermission(PERMISSIONS.BOXBUILD_PROJECT.CREATE),
  validateBody(createBoxBuildProjectSchema),
  boxbuildController.createProject,
);

boxbuildRoutes.get(
  '/projects/:id',
  checkPermission(PERMISSIONS.BOXBUILD_PROJECT.VIEW),
  boxbuildController.getProject,
);

boxbuildRoutes.get(
  '/projects/:projectId/sections',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.VIEW),
  boxbuildController.listSections,
);

// What every vendor holding this project's RFQ says about the requirements, per vendor —
// the read behind the "vendor X asked for these changes" editor. Registered before the two
// `/sections/:section` paths only for readability; `reviews` collides with nothing.
boxbuildRoutes.get(
  '/projects/:projectId/reviews',
  checkPermission(PERMISSIONS.BOXBUILD_REVIEW.VIEW),
  boxbuildReviewsController.listReviewsForCustomer,
);

// Before the two `/sections/:section` routes below: `firmware-boards` is a fixed
// segment and is shadowed by nothing here today — but keeping the specific path
// first is what stops a later `/projects/:projectId/:something` from swallowing it.
boxbuildRoutes.get(
  '/projects/:projectId/firmware-boards',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.VIEW),
  boxbuildController.listFirmwareBoards,
);
boxbuildRoutes.put(
  '/projects/:projectId/firmware-boards',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.UPDATE),
  validateBody(firmwareBoardSelectionSchema),
  boxbuildController.replaceFirmwareBoards,
);

boxbuildRoutes.get(
  '/projects/:projectId/sections/:section',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.VIEW),
  boxbuildController.getSection,
);
boxbuildRoutes.patch(
  '/projects/:projectId/sections/:section',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.UPDATE),
  boxbuildController.saveSection,
);

// A checklist card filling one file slot of a saved section. `path` is checked against the
// section's whitelist in the service, which knows the section from the path parameter.
boxbuildRoutes.post(
  '/projects/:projectId/sections/:section/files',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.UPDATE),
  validateBody(sectionFilesAttachSchema),
  boxbuildController.attachSectionFiles,
);
boxbuildRoutes.post(
  '/projects/:projectId/sections/:section/files/remove',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.UPDATE),
  validateBody(sectionFileRemoveSchema),
  boxbuildController.removeSectionFile,
);

// The customer's answer to ONE vendor's change request, saved as that vendor's own copy — the only
// way a section changes after submission, when the plain saves above refuse. `vendorOrgId` is
// validated here; `data` is resolved per `:section` in the service, as the plain saves do.
boxbuildRoutes.patch(
  '/projects/:projectId/sections/:section/vendor-specs',
  checkPermission(PERMISSIONS.BOXBUILD_PROJECT.VENDOR_SPECS),
  validateBody(vendorSpecSaveSchema),
  boxbuildController.saveVendorSpec,
);

boxbuildRoutes.get(
  '/projects/:projectId/boards/:boardIndex/sections/:section',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.VIEW),
  boxbuildController.getBoardSection,
);
boxbuildRoutes.patch(
  '/projects/:projectId/boards/:boardIndex/sections/:section',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.UPDATE),
  boxbuildController.saveBoardSection,
);

boxbuildRoutes.post(
  '/projects/:projectId/boards/:boardIndex/sections/:section/files',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.UPDATE),
  validateBody(sectionFilesAttachSchema),
  boxbuildController.attachBoardSectionFiles,
);
boxbuildRoutes.post(
  '/projects/:projectId/boards/:boardIndex/sections/:section/files/remove',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.UPDATE),
  validateBody(sectionFileRemoveSchema),
  boxbuildController.removeBoardSectionFile,
);

boxbuildRoutes.patch(
  '/projects/:projectId/boards/:boardIndex/sections/:section/vendor-specs',
  checkPermission(PERMISSIONS.BOXBUILD_PROJECT.VENDOR_SPECS),
  validateBody(vendorSpecSaveSchema),
  boxbuildController.saveBoardVendorSpec,
);

// Elecbits' gap questions and the customer's slot notes. Reading them is part of reading the
// requirements; answering one, or leaving a note in place of a file, is editing them.
boxbuildRoutes.get(
  '/projects/:projectId/queries',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.VIEW),
  boxbuildQueriesController.listForCustomer,
);
boxbuildRoutes.post(
  '/projects/:projectId/queries/:queryId/answer',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.UPDATE),
  validateBody(answerRequirementQuerySchema),
  boxbuildQueriesController.answer,
);
boxbuildRoutes.put(
  '/projects/:projectId/slot-notes',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.UPDATE),
  validateBody(slotNoteSchema),
  boxbuildQueriesController.putSlotNote,
);
boxbuildRoutes.delete(
  '/projects/:projectId/slot-notes/:queryId',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.UPDATE),
  boxbuildQueriesController.deleteSlotNote,
);

// Sourcing or manufacturing, then the stages a sourcing project buys. Both change what the
// requirement form owes, so they carry the same permission as saving a section of it.
boxbuildRoutes.put(
  '/projects/:projectId/engagement',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.UPDATE),
  validateBody(engagementModeSchema),
  boxbuildController.setEngagementMode,
);
boxbuildRoutes.post(
  '/projects/:projectId/sourcing-sections',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.UPDATE),
  validateBody(addSourcingSectionSchema),
  boxbuildController.addSourcingSection,
);

boxbuildRoutes.post(
  '/projects/:projectId/submit-requirements',
  checkPermission(PERMISSIONS.BOXBUILD_REQUIREMENT.SUBMIT),
  validateBody(submitRequirementsSchema),
  boxbuildController.submitRequirements,
);

boxbuildRoutes.get(
  '/projects/:projectId/quotes',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  boxbuildQuotesController.listForwardedQuotesForCustomer,
);

// What vendors have issued is read like what they have quoted: the same permission as the list
// of forwarded quotes above.
boxbuildRoutes.get(
  '/projects/:projectId/assembly-sops',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  boxbuildSopController.listIssuedForCustomer,
);

// And what they have published as their client quote, likewise.
boxbuildRoutes.get(
  '/projects/:projectId/client-quotes',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  boxbuildClientQuoteController.listPublishedForCustomer,
);

// A revision from a published quote's history is read as the list is.
boxbuildRoutes.get(
  '/projects/:projectId/client-quotes/:quoteId/revisions/:revisionNo',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  boxbuildClientQuoteController.getPublishedRevisionForCustomer,
);

// Feedback on a client quote is the customer's answer to the vendor's prices, so it carries the
// permission that accepting a quote does, owner-held unless delegated.
boxbuildRoutes.put(
  '/projects/:projectId/client-quotes/:quoteId/feedback',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.ACCEPT),
  validateBody(saveClientQuoteFeedbackSchema, { maxIssues: 50 }),
  boxbuildClientQuoteController.saveFeedbackForCustomer,
);

// And the reports they have published beside it, likewise.
boxbuildRoutes.get(
  '/projects/:projectId/client-reports',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.VIEW),
  boxbuildClientReportController.listPublishedForCustomer,
);

// Accepting a quote is what a PO is raised against, so it is an owner's decision.
// `selectionId: null` clears it.
boxbuildRoutes.put(
  '/projects/:projectId/quotes/selection',
  checkPermission(PERMISSIONS.BOXBUILD_QUOTE.ACCEPT),
  validateBody(setBoxBuildAcceptedQuoteSchema),
  boxbuildQuotesController.setAcceptedQuoteForCustomer,
);

boxbuildRoutes.get(
  '/projects/:projectId/dashboard',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.VIEW),
  boxbuildProductionController.getCustomerDashboard,
);

// The traced build of the project, unit by unit, and its closure: production reads.
boxbuildRoutes.get(
  '/projects/:projectId/traceability/summary',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.VIEW),
  boxbuildTraceabilityController.customerSummary,
);

boxbuildRoutes.get(
  '/projects/:projectId/traceability/units',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.VIEW),
  validateQuery(traceUnitQuerySchema),
  boxbuildTraceabilityController.customerUnits,
);

boxbuildRoutes.get(
  '/projects/:projectId/traceability/units/:imei',
  checkPermission(PERMISSIONS.BOXBUILD_PRODUCTION.VIEW),
  boxbuildTraceabilityController.customerUnit,
);
