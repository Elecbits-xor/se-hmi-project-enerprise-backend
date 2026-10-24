import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import {
  actForCustomer,
  checkPermission,
  loadMembership,
} from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { sourcingController } from './sourcing.controller.js';
import {
  createProjectSchema,
  setLineCategorySchema,
  setSelectionsSchema,
  updateProjectSchema,
} from './sourcing.schema.js';

/**
 * Component-sourcing routes (mounted at
 * /api/v1/customer/orgs/:orgId/component-sourcing).
 *
 *   POST  /projects                        create a project from an uploaded BOM
 *   GET   /projects/:projectId             fetch one project
 *   PATCH /projects/:projectId             reshape it before it is shared
 *   GET   /bom-files/:bomFileId/quotations poll a BOM file's quotations
 *   PATCH /lines/:lineId/selected-offer    manually select / clear a line's offer
 *   GET   /projects/:projectId/timeline    where the project stands, stage by stage
 *   PUT   /lines/:lineId/category          file a line's part left under Other, for this project
 *
 * Protected: the caller must present a valid Cognito access token and be a member
 * of the org in the path. The chain runs authenticate -> loadMembership ->
 * (validateBody ->) controller. `mergeParams` so `:orgId` from the parent mount is
 * visible to loadMembership.
 */
export const sourcingRoutes = Router({ mergeParams: true });

sourcingRoutes.use(authenticate, loadMembership);

sourcingRoutes.post(
  '/projects',
  // The admin console creates the project for one of its customers.
  actForCustomer,
  checkPermission(PERMISSIONS.SOURCING_PROJECT.CREATE),
  validateBody(createProjectSchema),
  sourcingController.createProject,
);

// Reshape a project that has not gone out yet: rename it, restrike quantities, drop lines, and
// attach more uploaded BOMs — one body, one transaction, because that is one sitting.
// Guarded by CREATE rather than a new `:update` permission — the permission set is seeded and
// granted per role, so a new key would leave the endpoint unreachable for every existing
// member until each role was re-granted, and whoever may create a project may shape one that
// has not been sent anywhere. Files are not edited here: a BOM is added through the upload
// endpoint and removed through the upload delete, which takes its line items with it.
sourcingRoutes.patch(
  '/projects/:projectId',
  checkPermission(PERMISSIONS.SOURCING_PROJECT.CREATE),
  validateBody(updateProjectSchema),
  sourcingController.updateProject,
);

sourcingRoutes.get(
  '/projects/:projectId',
  checkPermission(PERMISSIONS.SOURCING_PROJECT.VIEW),
  sourcingController.getProject,
);

// Poll a BOM file's quotations: progress counts + every line with its per-provider
// offers. The frontend polls this while enrichment runs.
sourcingRoutes.get(
  '/bom-files/:bomFileId/quotations',
  checkPermission(PERMISSIONS.SOURCING_QUOTE.VIEW),
  sourcingController.getQuotations,
);

// The per-vendor roll-up of what the customer has accepted — what each PO will contain and each
// checkout will charge. Read-only; no vendor is named because the point is to list them all.
sourcingRoutes.get(
  '/projects/:projectId/vendor-totals',
  checkPermission(PERMISSIONS.SOURCING_QUOTE.VIEW),
  sourcingController.getVendorTotals,
);

// Where the project stands, stage by stage — derived on read, so there is nothing to advance.
// Behind the project's VIEW permission: the timeline is a summary of the project, not a quote.
sourcingRoutes.get(
  '/projects/:projectId/timeline',
  checkPermission(PERMISSIONS.SOURCING_PROJECT.VIEW),
  sourcingController.getTimeline,
);

// Accept (or clear) vendors' forwarded quotes across the project's lines. Bulk and project-
// scoped rather than one call per line: the customer's action is "source these lines from this
// vendor", and applying it in pieces can leave the project split across two vendors mid-way.
sourcingRoutes.patch(
  '/projects/:projectId/selections',
  checkPermission(PERMISSIONS.SOURCING_QUOTE.ACCEPT),
  validateBody(setSelectionsSchema),
  sourcingController.setSelections,
);

// File a line's part the automatic categories left under Other. Guarded by the same CREATE
// permission as reshaping a project, for the same reason: a new key would leave it unreachable
// until every role was re-granted, and whoever may build a sourcing project may say what its parts
// are.
sourcingRoutes.put(
  '/lines/:lineId/category',
  checkPermission(PERMISSIONS.SOURCING_PROJECT.CREATE),
  validateBody(setLineCategorySchema),
  sourcingController.setLineCategory,
);

// Mint the org's own part codes for this project's lines. Guarded by the same CREATE permission
// as the category above, and for the same reason: both say what this org's parts ARE, and a new
// key would be unreachable until every role was re-granted. No body — the project names the
// lines, and minting for only some of them is a distinction nobody has asked for.
sourcingRoutes.post(
  '/projects/:projectId/material-codes',
  checkPermission(PERMISSIONS.SOURCING_PROJECT.CREATE),
  sourcingController.generateMaterialCodes,
);
