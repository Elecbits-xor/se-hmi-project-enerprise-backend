import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { projectCopyController } from '../project-copy/project-copy.controller.js';
import { sourcingController } from '../sourcing/sourcing.controller.js';
import { rfqController } from './rfq.controller.js';
import { rfqInboxQuerySchema } from './rfq.schema.js';

/**
 * Vendor-portal RFQ routes, mounted at /api/v1/vendor/orgs/:orgId/rfq.
 *
 *   GET  /                          the vendor's RFQ inbox (filter ?status, ?search, paged)
 *   GET  /projects/:projectId       a shared project's full spec (gated by resolveInvitedVendor)
 *   POST /projects/:projectId/copy  copy it into one of the platform vendor's own projects
 *   GET  /projects/:projectId/timeline  this vendor's own journey on a shared sourcing, fab or
 *                                       assembly project
 *
 * The copy lives on this router rather than one of its own: the button is on the RFQ screen, and
 * a second router sharing the /rfq mount would make the route table impossible to read. Its
 * handler is in the project-copy feature, which owns the rules.
 *
 * Open to any member of the vendor org (read-only). The chain runs authenticate ->
 * loadMembership -> (validateQuery ->) controller. `mergeParams` so `:orgId` from the parent
 * mount reaches loadMembership, which resolves the caller's VENDOR-face membership.
 */
export const vendorRfqRoutes = Router({ mergeParams: true });

vendorRfqRoutes.use(authenticate, loadMembership);

vendorRfqRoutes.get(
  '/',
  checkPermission(PERMISSIONS.RFQ.VIEW),
  validateQuery(rfqInboxQuerySchema),
  rfqController.listInbox,
);

vendorRfqRoutes.get(
  '/projects/:projectId',
  checkPermission(PERMISSIONS.RFQ.VIEW),
  rfqController.viewProject,
);

// Every real guard is in the project-copy service — only the platform vendor may copy, the
// project must have been shared with the caller, a copy cannot be copied, and one project yields
// one copy. The permission here only establishes that the caller may see this tree at all.
vendorRfqRoutes.post(
  '/projects/:projectId/copy',
  checkPermission(PERMISSIONS.RFQ.VIEW),
  projectCopyController.copyProject,
);

// The vendor's own journey on a sourcing, fab or assembly project: RFQ received → quote → PO/PI → paid → shipped →
// received → inspected. On this router for the same reason as the copy — it is read from the RFQ
// screen — with its handler in the sourcing feature, which owns the timeline.
vendorRfqRoutes.get(
  '/projects/:projectId/timeline',
  checkPermission(PERMISSIONS.RFQ.VIEW),
  sourcingController.getVendorTimeline,
);
