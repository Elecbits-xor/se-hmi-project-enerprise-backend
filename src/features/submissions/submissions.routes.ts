import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { submissionsController } from './submissions.controller.js';
import { createSubmissionSchema } from './submissions.schema.js';

/**
 * Submissions routes — a member's feedback to the Elecbits team. Mounted on two trees:
 *
 *   /api/v1/customer/orgs/:orgId/submissions   (the admin console writes through this one)
 *   /api/v1/vendor/orgs/:orgId/submissions
 *
 *   POST /   { message, rating? }  -> 201 Submission
 *
 * One router on both, so the face a row records is the tree it came through: `loadMembership`
 * resolves the caller on that face, and the controller stamps it from there.
 *
 * Deliberately ungated (listed in `UNGATED_ROUTES`): any member may send feedback, and only into
 * their own org. A permission would also have to exist per face, and feedback is not something to
 * withhold from a role.
 */
export const submissionsRoutes = Router({ mergeParams: true });

submissionsRoutes.use(authenticate, loadMembership);

submissionsRoutes.post(
  '/',
  validateBody(createSubmissionSchema),
  submissionsController.create,
);
