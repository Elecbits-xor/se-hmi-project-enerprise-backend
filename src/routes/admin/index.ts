import { Router } from 'express';
import { adminOrganizationsRoutes } from '../../features/organizations/index.js';

/**
 * Composition root for the **admin portal** — `/api/v1/admin`.
 *
 * The admin portal is how an org's own people run that org across both of its faces at once.
 * It is switched on per org with `organizations.admin_portal_enabled`, and everyone already
 * inside that org — through whichever face — may use it.
 *
 * ⚠ The console has no tree of its own beyond this. It signs in, reads `/me`, and does all of
 * its work on the customer and vendor trees with that session; the one thing neither of them
 * can answer is the platform-wide org list its org picker needs, so that alone is mounted here.
 *
 * This tree binds no portal: `admin` is not a membership face, so nothing mounted here may call
 * `portalOf(req)`.
 */
export const adminRoutes = Router();

// Every org on the platform, for the console's org picker.
adminRoutes.use('/orgs', adminOrganizationsRoutes);
