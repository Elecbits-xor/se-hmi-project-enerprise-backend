import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { componentSourcingController } from './component-sourcing.controller.js';
import {
  attachBomsSchema,
  createProjectSchema,
  setSelectionsSchema,
  updateProjectSchema,
} from './component-sourcing.schema.js';

/**
 * Component-sourcing routes (mounted at
 * /api/v1/customer/orgs/:orgId/component-sourcing).
 *
 *   POST  /projects                        create a project from an uploaded BOM
 *   GET   /projects/:projectId             fetch one project
 *   PATCH /projects/:projectId             reshape it before it is shared
 *   POST  /projects/:projectId/bom-files   attach more uploaded BOMs to it
 *   GET   /bom-files/:bomFileId/quotations poll a BOM file's quotations
 *   PATCH /lines/:lineId/selected-offer    manually select / clear a line's offer
 *
 * Protected: the caller must present a valid Cognito access token and be a member
 * of the org in the path. The chain runs authenticate -> loadMembership ->
 * (validateBody ->) controller. `mergeParams` so `:orgId` from the parent mount is
 * visible to loadMembership.
 */
export const componentSourcingRoutes = Router({ mergeParams: true });

componentSourcingRoutes.use(authenticate, loadMembership);

componentSourcingRoutes.post(
  '/projects',
  checkPermission(PERMISSIONS.SOURCING_PROJECT.CREATE),
  validateBody(createProjectSchema),
  componentSourcingController.createProject,
);

// Reshape a project that has not gone out yet: rename it, restrike quantities, drop lines.
// Guarded by CREATE rather than a new `:update` permission — the permission set is seeded and
// granted per role, so a new key would leave the endpoint unreachable for every existing
// member until each role was re-granted, and whoever may create a project may shape one that
// has not been sent anywhere. Files are not edited here: a BOM is added through the upload
// endpoint and removed through the upload delete, which takes its line items with it.
componentSourcingRoutes.patch(
  '/projects/:projectId',
  checkPermission(PERMISSIONS.SOURCING_PROJECT.CREATE),
  validateBody(updateProjectSchema),
  componentSourcingController.updateProject,
);

// Attach already-uploaded BOMs to an existing project. The other half of project creation:
// an upload leaves the file unattached with no line items, and until this existed only
// creating a project could claim one — so a project's BOM was fixed for life.
componentSourcingRoutes.post(
  '/projects/:projectId/bom-files',
  checkPermission(PERMISSIONS.SOURCING_PROJECT.CREATE),
  validateBody(attachBomsSchema),
  componentSourcingController.attachBoms,
);

componentSourcingRoutes.get(
  '/projects/:projectId',
  checkPermission(PERMISSIONS.SOURCING_PROJECT.VIEW),
  componentSourcingController.getProject,
);

// Poll a BOM file's quotations: progress counts + every line with its per-provider
// offers. The frontend polls this while enrichment runs.
componentSourcingRoutes.get(
  '/bom-files/:bomFileId/quotations',
  checkPermission(PERMISSIONS.SOURCING_QUOTE.VIEW),
  componentSourcingController.getQuotations,
);

// The per-vendor roll-up of what the customer has accepted — what each PO will contain and each
// checkout will charge. Read-only; no vendor is named because the point is to list them all.
componentSourcingRoutes.get(
  '/projects/:projectId/vendor-totals',
  checkPermission(PERMISSIONS.SOURCING_QUOTE.VIEW),
  componentSourcingController.getVendorTotals,
);

// Accept (or clear) vendors' forwarded quotes across the project's lines. Bulk and project-
// scoped rather than one call per line: the customer's action is "source these lines from this
// vendor", and applying it in pieces can leave the project split across two vendors mid-way.
componentSourcingRoutes.patch(
  '/projects/:projectId/selections',
  checkPermission(PERMISSIONS.SOURCING_QUOTE.ACCEPT),
  validateBody(setSelectionsSchema),
  componentSourcingController.setSelections,
);
