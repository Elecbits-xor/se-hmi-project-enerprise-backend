import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership, requireRole } from '../../middleware/authorize.js';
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
 * authenticate -> loadMembership -> (requireRole ->) (validateBody ->) controller. `mergeParams`
 * so `:orgId` from the parent mount reaches loadMembership.
 */
export const customerRfqRoutes = Router({ mergeParams: true });

customerRfqRoutes.use(authenticate, loadMembership);

customerRfqRoutes.post(
  '/projects/:projectId/recipients',
  requireRole('owner'),
  validateBody(sendRfqSchema),
  rfqController.sendRfq,
);

customerRfqRoutes.get('/projects/:projectId/recipients', rfqController.listRecipients);
