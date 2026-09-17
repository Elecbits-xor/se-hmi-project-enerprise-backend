import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { boxbuildController } from './boxbuild.controller.js';
import { boxbuildQuotesController } from './boxbuild.quotes.controller.js';
import { setBoxBuildAcceptedQuoteSchema } from './boxbuild.quotes.schema.js';
import { boxbuildReviewsController } from './boxbuild.reviews.controller.js';
import {
  createBoxBuildProjectSchema,
  firmwareBoardSelectionSchema,
  submitRequirementsSchema,
} from './boxbuild.schema.js';

/**
 * Box Build routes (mounted at /api/v1/customer/orgs/:orgId/boxbuild).
 *
 * Quotes, once vendors have forwarded them:
 *
 *   GET  /projects/:projectId/quotes            every vendor org's forwarded quote (any member)
 *   PUT  /projects/:projectId/quotes/selection  accept one forwarded quote / clear it (owner)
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
 * PATCH rather than PUT on both: the resource the caller is building is the project's
 * requirement set, and one save fills in a named part of it. The part itself is still
 * written whole — a section's payload replaces the stored one rather than merging into
 * it, because the form posts the whole section on "Mark as Complete" — but no single
 * request ever carries a complete representation of what sits at the project, so PUT
 * would promise a wholesale replace this endpoint does not do.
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
  checkPermission('boxbuild-project:create'),
  validateBody(createBoxBuildProjectSchema),
  boxbuildController.createProject,
);

boxbuildRoutes.get(
  '/projects/:id',
  checkPermission('boxbuild-project:view'),
  boxbuildController.getProject,
);

boxbuildRoutes.get(
  '/projects/:projectId/sections',
  checkPermission('boxbuild-requirement:view'),
  boxbuildController.listSections,
);

// What every vendor holding this project's RFQ says about the requirements, per vendor —
// the read behind the "vendor X asked for these changes" editor. Registered before the two
// `/sections/:section` paths only for readability; `reviews` collides with nothing.
boxbuildRoutes.get(
  '/projects/:projectId/reviews',
  checkPermission('boxbuild-review:view'),
  boxbuildReviewsController.listReviewsForCustomer,
);

// Before the two `/sections/:section` routes below: `firmware-boards` is a fixed
// segment and is shadowed by nothing here today — but keeping the specific path
// first is what stops a later `/projects/:projectId/:something` from swallowing it.
boxbuildRoutes.get(
  '/projects/:projectId/firmware-boards',
  checkPermission('boxbuild-requirement:view'),
  boxbuildController.listFirmwareBoards,
);
boxbuildRoutes.put(
  '/projects/:projectId/firmware-boards',
  checkPermission('boxbuild-requirement:update'),
  validateBody(firmwareBoardSelectionSchema),
  boxbuildController.replaceFirmwareBoards,
);

boxbuildRoutes.get(
  '/projects/:projectId/sections/:section',
  checkPermission('boxbuild-requirement:view'),
  boxbuildController.getSection,
);
boxbuildRoutes.patch(
  '/projects/:projectId/sections/:section',
  checkPermission('boxbuild-requirement:update'),
  boxbuildController.saveSection,
);

boxbuildRoutes.get(
  '/projects/:projectId/boards/:boardIndex/sections/:section',
  checkPermission('boxbuild-requirement:view'),
  boxbuildController.getBoardSection,
);
boxbuildRoutes.patch(
  '/projects/:projectId/boards/:boardIndex/sections/:section',
  checkPermission('boxbuild-requirement:update'),
  boxbuildController.saveBoardSection,
);

boxbuildRoutes.post(
  '/projects/:projectId/submit-requirements',
  checkPermission('boxbuild-requirement:submit'),
  validateBody(submitRequirementsSchema),
  boxbuildController.submitRequirements,
);

boxbuildRoutes.get(
  '/projects/:projectId/quotes',
  checkPermission('boxbuild-quote:view'),
  boxbuildQuotesController.listForwardedQuotesForCustomer,
);

// Accepting a quote is what a PO is raised against, so it is an owner's decision.
// `selectionId: null` clears it.
boxbuildRoutes.put(
  '/projects/:projectId/quotes/selection',
  checkPermission('boxbuild-quote:accept', { legacyOwnerOnly: true }),
  validateBody(setBoxBuildAcceptedQuoteSchema),
  boxbuildQuotesController.setAcceptedQuoteForCustomer,
);
