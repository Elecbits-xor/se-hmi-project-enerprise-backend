import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validateBody } from '../../middleware/validateBody.js';
import { meController } from './me.controller.js';
import { updateProfileSchema } from './me.schema.js';

/**
 * `/me` route (mounted at /api/v1/<portal>/me on every portal tree).
 *
 *   GET /   -> 200 MeProfile
 *
 * Authenticated but NOT org-scoped, so `loadMembership` must not run here: it
 * resolves `:orgId` from the path, and this route has none — it would reject every
 * call with a 400. The memberships this returns ARE the answer to "which orgs may
 * I call `/orgs/:orgId/...` for", so requiring one up front is circular.
 *
 * Scoped to the portal it's mounted under: the response lists the caller's
 * memberships on that face only, so a client discovers its org ids and roles for
 * the front door it is actually talking to. An empty list means no access here.
 */
export const meRoutes = Router();

meRoutes.get('/', authenticate, meController.getMe);
meRoutes.patch('/', authenticate, validateBody(updateProfileSchema), meController.update);

/**
 * `/admin/me` — the orgs the caller may ADMINISTER.
 *
 * Its own router rather than the one above, because the admin tree binds no portal: `admin` is
 * a door, not a membership face, so `portalOf(req)` has nothing to answer and `getMe` would
 * throw 500. The rows come from the org's `admin_portal_enabled` flag instead.
 *
 * No PATCH: editing a profile is the same identity whichever door it is reached through, so it
 * stays on the portal trees that already carry it rather than being offered twice.
 */
export const adminMeRoutes = Router();

adminMeRoutes.get('/', authenticate, meController.getAdminMe);
