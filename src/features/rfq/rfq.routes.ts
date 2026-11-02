import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { rfqController } from './rfq.controller.js';
import { sendRfqSchema } from './rfq.schema.js';

/**
 * Customer-portal RFQ-share routes, mounted at
 * /api/v1/customer/orgs/:orgId/rfq.
 *
 *   POST /projects/:projectId/recipients   share the project's RFQ with vendors — owner/admin
 *   GET  /projects/:projectId/recipients   who the project has been shared with — any member
 *
 * Sharing commits the company to exposing a project to another org, so it's a management
 * action (owner/admin); reading who it's shared with is open to any member. The chain runs
 * authenticate -> loadMembership -> (requireOwner ->) (validateBody ->) controller. `mergeParams`
 * so `:orgId` from the parent mount reaches loadMembership.
 */
export const customerRfqRoutes = Router({ mergeParams: true });

customerRfqRoutes.use(authenticate, loadMembership);

customerRfqRoutes.post(
  '/projects/:projectId/recipients',
  checkPermission(PERMISSIONS.RFQ.SEND, { legacyOwnerOnly: true }),
  validateBody(sendRfqSchema),
  rfqController.sendRfq,
);

// Withdraw the RFQ from one vendor that has not quoted yet. Gated like the send it undoes.
customerRfqRoutes.delete(
  '/projects/:projectId/recipients/:vendorOrgId',
  checkPermission(PERMISSIONS.RFQ.SEND, { legacyOwnerOnly: true }),
  rfqController.unsendRfq,
);

customerRfqRoutes.get(
  '/projects/:projectId/recipients',
  checkPermission(PERMISSIONS.RFQ.VIEW),
  rfqController.listRecipients,
);
