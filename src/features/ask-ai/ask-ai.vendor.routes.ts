import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { askAiController } from './ask-ai.controller.js';
import { setProjectAskAiSchema } from './ask-ai.schema.js';

/**
 * The Xoro switch — mounted at /api/v1/vendor/orgs/:orgId/projects/:projectId/ask-ai.
 *
 *   PUT /   { enabled }   -> 200 ProjectAskAi
 *
 * On the vendor tree because that is where Elecbits reaches both kinds of project it switches:
 * its own, and the ones customers share with it through an RFQ, which is the vendor side's
 * relation. `:orgId` is the caller's OWN vendor org, as on every vendor route.
 *
 * `ask-ai:manage` is owner-held unless delegated: the seed puts it in the Organization group and
 * not in Standard Access, so it does not reach every member. Being the Elecbits org and reaching
 * the project are the service's rules on top. `mergeParams` so the params from the mount reach loadMembership and the controller.
 */
export const vendorAskAiRoutes = Router({ mergeParams: true });

vendorAskAiRoutes.use(authenticate, loadMembership);

vendorAskAiRoutes.put(
  '/',
  checkPermission(PERMISSIONS.ASK_AI.MANAGE),
  validateBody(setProjectAskAiSchema),
  askAiController.setForProject,
);
