import { Router } from 'express';
import { adminOverviewController } from './admin-overview.controller.js';

/**
 * The admin home — mounted at /api/v1/admin/orgs/:orgId/overview.
 *
 *   GET /   what is waiting on this org, across both faces
 *
 * No gate of its own. The org-scoped admin tree already runs `authenticate` and
 * `loadAdminOrgAccess` once for every mount under it, and this read must not invent a
 * permission key the membership faces do not share. `mergeParams` so `:orgId` is visible
 * if a later handler needs the path; the org actually read is `req.membership`.
 */
export const adminOverviewRoutes = Router({ mergeParams: true });

adminOverviewRoutes.get('/', adminOverviewController.get);
