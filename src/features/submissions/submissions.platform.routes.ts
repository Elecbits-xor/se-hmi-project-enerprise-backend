import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { submissionsController } from './submissions.controller.js';
import {
  listSubmissionsQuerySchema,
  updateSubmissionStatusSchema,
} from './submissions.schema.js';

/**
 * Submissions routes for the PLATFORM portal — mounted at /api/v1/platform/submissions.
 *
 *   GET   /       list submissions across ALL orgs (filter by portal/status, paged) — god-mode
 *   PATCH /:id    { status }  triage a submission (open/closed)
 *
 * Cross-tenant by design (no `:orgId` — the staff inbox spans customers), so it gates on
 * loadPlatformMembership, not the org-scoped loadMembership.
 */
export const platformSubmissionsRoutes = Router();

platformSubmissionsRoutes.use(authenticate, loadPlatformMembership);

platformSubmissionsRoutes.get(
  '/',
  validateQuery(listSubmissionsQuerySchema),
  submissionsController.listForPlatform,
);

platformSubmissionsRoutes.patch(
  '/:id',
  validateBody(updateSubmissionStatusSchema),
  submissionsController.updateStatus,
);
