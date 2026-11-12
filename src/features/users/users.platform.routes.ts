import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership } from '../../middleware/authorize.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { usersController } from './users.controller.js';
import { listPlatformUsersQuerySchema } from './users.schema.js';

/**
 * User directory routes for the PLATFORM portal — mounted at /api/v1/platform/users.
 *
 *   GET /   list every user with their orgs and memberships (search, paged) — god-mode
 *
 * Cross-tenant by design (no `:orgId` in the path), so the chain uses
 * `loadPlatformMembership` rather than the org-scoped `loadMembership`.
 */
export const platformUsersRoutes = Router();

platformUsersRoutes.use(authenticate, loadPlatformMembership);

platformUsersRoutes.get(
  '/',
  validateQuery(listPlatformUsersQuerySchema),
  usersController.listUsers,
);
