import { Router } from 'express';
import { authRoutes } from '../../features/auth/index.js';
import { withPortal } from '../../middleware/portal.js';

/**
 * Composition root for the **vendor portal** — `/api/v1/vendor`.
 *
 * Account-level auth is live: this tree mounts the same `authRoutes` object the
 * customer tree does, and `withPortal('vendor')` runs first, so `signup` reads
 * 'vendor' from `portalOf(req)` and the new org gets a vendor face. That binding
 * is the whole mechanism — there is no body field asking for a portal, and no
 * branch inside a handler.
 *
 * Still to come: `/me`, invitation acceptance, and the org-scoped tree.
 *
 * What must NOT be copied wholesale from customer/index.ts is the org-scoped
 * feature list. Those tables are scoped by `org_id` alone, so mounting them here
 * would let a vendor-side member of a two-faced org read the customer side's
 * projects. Each needs the call: portal-specific (projects and everything under
 * them) or genuinely shared (billing profiles, addresses — one company, one
 * GSTIN). See docs/14 D6.
 */
export const vendorRoutes = Router();

vendorRoutes.use(withPortal('vendor'));

// --- Account-level: no org in context yet -----------------------------------
vendorRoutes.use('/auth', authRoutes);

// Stub so the prefix is visibly live while the rest of the tree is built out.
vendorRoutes.get('/', (_req, res) => {
  res.json({ portalType: 'vendor', status: 'not_yet_available' });
});
