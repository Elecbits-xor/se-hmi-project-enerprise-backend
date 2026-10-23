import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { poPiController } from './po-pi.controller.js';
import { issuePoSchema, piResponseSchema, poPiListQuerySchema } from './po-pi.schema.js';

/**
 * Customer-portal PO→PI routes, mounted at /api/v1/customer/orgs/:orgId/po.
 *
 *   GET  /                         paginated list of all the customer's PO/PI agreements
 *   POST /projects/:projectId      issue the PO for a project (owner) — auto-generated from the offer
 *   GET  /projects/:projectId      the project's current agreement (status + live quote)
 *   POST /projects/:projectId/pi-response   accept/reject the PI (owner)
 *
 * Issuing / responding is a company commitment → owner-only; reads are any member. `mergeParams`
 * so `:orgId` reaches loadMembership.
 */
export const customerPoPiRoutes = Router({ mergeParams: true });

customerPoPiRoutes.use(authenticate, loadMembership);

customerPoPiRoutes.get(
  '/',
  checkPermission(PERMISSIONS.PO.VIEW),
  validateQuery(poPiListQuerySchema),
  poPiController.listForCustomer,
);
customerPoPiRoutes.post(
  '/projects/:projectId',
  checkPermission(PERMISSIONS.PO.CREATE, { legacyOwnerOnly: true }),
  validateBody(issuePoSchema),
  poPiController.issuePo,
);
customerPoPiRoutes.get(
  '/projects/:projectId',
  checkPermission(PERMISSIONS.PO.VIEW),
  poPiController.getForCustomer,
);
/*
 * The generated PDF. A read, so PO.VIEW rather than a commitment permission — and deliberately
 * one route for both papers: the PO and the PI are the same document with a different title,
 * and two routes would be two places to keep the gate in step.
 *
 * `:vendorOrgId` because a project carries one agreement per vendor and the customer has to say
 * whose paper it wants.
 */
customerPoPiRoutes.get(
  '/projects/:projectId/vendors/:vendorOrgId/documents/:kind',
  checkPermission(PERMISSIONS.PO.VIEW),
  poPiController.getDocumentForCustomer,
);
customerPoPiRoutes.post(
  '/projects/:projectId/pi-response',
  checkPermission(PERMISSIONS.PI.RESPOND, { legacyOwnerOnly: true }),
  validateBody(piResponseSchema),
  poPiController.respondToPi,
);
