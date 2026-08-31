import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership, requireRole } from '../../middleware/authorize.js';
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
  validateQuery(poPiListQuerySchema),
  poPiController.listForVendor,
);
vendorPoPiRoutes.get('/projects/:projectId', poPiController.getForVendor);
vendorPoPiRoutes.post(
  '/projects/:projectId/po-response',
  requireRole('owner'),
  validateBody(poResponseSchema),
  poPiController.respondToPo,
);
vendorPoPiRoutes.post(
  '/projects/:projectId/pi',
  requireRole('owner'),
  validateBody(issuePiSchema),
  poPiController.issuePi,
);
