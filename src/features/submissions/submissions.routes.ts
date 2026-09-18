import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { submissionsController } from './submissions.controller.js';
import { createSubmissionSchema } from './submissions.schema.js';

/**
 * Submissions routes (mounted at /api/v1/customer/orgs/:orgId/submissions). A member of the
 * org submits a consult query (feedback later — same endpoint, different `kind`).
 *
 *   POST /   { kind, ... }  -> 201 Submission
 *
 * Protected: valid token + membership of the org in the path. `mergeParams` so `:orgId` from
 * the parent mount reaches loadMembership.
 */
export const submissionsRoutes = Router({ mergeParams: true });

submissionsRoutes.use(authenticate, loadMembership);

submissionsRoutes.post(
  '/',
  checkPermission(PERMISSIONS.SUBMISSION.CREATE),
  validateBody(createSubmissionSchema),
  submissionsController.create,
);
