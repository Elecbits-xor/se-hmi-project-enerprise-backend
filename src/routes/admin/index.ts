import { Router } from 'express';
import { adminDocumentsRoutes } from '../../features/documents/index.js';

/**
 * Composition root for the **admin portal** — `/api/v1/admin`.
 *
 * The admin portal is how an org's own people run that org across both of its faces at once.
 * It is switched on per org with `organizations.admin_portal_enabled`, and everyone already
 * inside that org — through whichever face — may use it.
 *
 * ⚠ The console has no tree of its own beyond this. It signs in, reads `/me`, and does all of
 * its work on the customer and vendor trees with that session. What is mounted here is what
 * neither of them can answer: the reads that merge an org's two faces into one list.
 *
 * This tree binds no portal: `admin` is not a membership face, so nothing mounted here may call
 * `portalOf(req)`.
 */
export const adminRoutes = Router();

// One org's files on both faces as one list. Gated per face inside the route
// (loadFaceMemberships), since this tree binds no portal for `loadMembership` to read.
adminRoutes.use('/orgs/:orgId/documents', adminDocumentsRoutes);
