import { Router } from 'express';
import { withPortal } from '../../middleware/portal.js';

/**
 * Composition root for the **vendor portal** — `/api/v1/vendor`.
 *
 * PLACEHOLDER: nothing is mounted, so everything here 404s apart from the stub
 * below. That now includes signup — it takes its portal from `portalOf(req)`, so a
 * vendor org can only be created once `/auth` is mounted here. There is no body
 * field to ask for a vendor face from the customer tree.
 *
 * When it's built, most of it is mounting the shared routers the customer tree
 * already uses (see customer/index.ts): `withPortal('vendor')` first, then
 * `/auth`, `/me`, then an `/orgs/:orgId` router with `mergeParams: true`. Mounting
 * `/auth` is what re-opens vendor signup, and it needs the vendor paths registered
 * in `auth.docs.ts` alongside it.
 *
 * What must NOT be copied wholesale is the org-scoped feature list. Those tables
 * are scoped by `org_id` alone, so mounting them here would let a vendor-side
 * member of a two-faced org read the customer side's projects. Each needs the call:
 * portal-specific (projects and everything under them) or genuinely shared (billing
 * profiles, addresses — one company, one GSTIN). See docs/14 D6.
 */
export const vendorRoutes = Router();

vendorRoutes.use(withPortal('vendor'));

// Stub so the prefix is visibly live. No auth, no membership, no database.
vendorRoutes.get('/', (_req, res) => {
  res.json({ portalType: 'vendor', status: 'not_yet_available' });
});
