import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { poPiController } from './po-pi.controller.js';
import { issuePiSchema, poPiListQuerySchema, poResponseSchema } from './po-pi.schema.js';

/**
 * Vendor-portal PO→PI routes, mounted at /api/v1/vendor/orgs/:orgId/po.
 *
 *   GET  /                         paginated inbox: POs issued to this vendor
 *   GET  /projects/:projectId      one agreement's detail (gated to its vendor)
 *   POST /projects/:projectId/po-response   accept/reject the PO (owner)
 *   POST /projects/:projectId/pi   issue the PI (owner)
 *
 * Responding / issuing is owner-only; reads are any member. Every route is additionally gated in
 * the service by the RFQ share (`resolveInvitedVendor`). `mergeParams` so `:orgId` reaches
 * loadMembership (vendor face).
 */
export const vendorPoPiRoutes = Router({ mergeParams: true });

vendorPoPiRoutes.use(authenticate, loadMembership);

vendorPoPiRoutes.get(
  '/',
  checkPermission(PERMISSIONS.PO.VIEW),
  validateQuery(poPiListQuerySchema),
  poPiController.listForVendor,
);
vendorPoPiRoutes.get(
  '/projects/:projectId',
  checkPermission(PERMISSIONS.PO.VIEW),
  poPiController.getForVendor,
);
/* The vendor's own copy of either paper. No vendor id in the path: the caller is the vendor. */
vendorPoPiRoutes.get(
  '/projects/:projectId/documents/:kind',
  checkPermission(PERMISSIONS.PO.VIEW),
  poPiController.getDocumentForVendor,
);
vendorPoPiRoutes.post(
  '/projects/:projectId/po-response',
  checkPermission(PERMISSIONS.PO.RESPOND, { legacyOwnerOnly: true }),
  validateBody(poResponseSchema),
  poPiController.respondToPo,
);
vendorPoPiRoutes.post(
  '/projects/:projectId/pi',
  checkPermission(PERMISSIONS.PI.CREATE, { legacyOwnerOnly: true }),
  validateBody(issuePiSchema),
  poPiController.issuePi,
);
