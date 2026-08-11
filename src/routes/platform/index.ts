import { Router } from 'express';
import { withPortal } from '../../middleware/portal.js';

/**
 * Composition root for the **platform portal** (XOR admin) — `/api/v1/platform`.
 *
 * PLACEHOLDER, and the tree that will diverge most rather than reusing the others.
 * It won't follow the `/orgs/:orgId` shape: platform access is cross-org by
 * definition ("list every org", "act as org X"), so it gets routes with no org in
 * the path. That asymmetry is the main reason portal is a path prefix at all — a
 * header would have had nowhere to put them (docs/14 D1).
 *
 * A platform membership cannot be self-served: signup reads its portal from
 * `portalOf(req)` and no auth router is mounted on this tree, so 'platform' is
 * unreachable by construction rather than by a validation rule. Keep it that way —
 * mounting `authRoutes` here would hand anyone a god-mode-shaped org. When god-mode
 * lands, gate it on `organizations.is_platform_owner` (the XOR org), never on
 * `portal_type = 'platform'` alone.
 *
 * What lands here: `is_platform_owner`, the god-mode branch, `GET /orgs`, the act-as
 * tree, and the `audit_log` those acts require.
 */
export const platformRoutes = Router();

platformRoutes.use(withPortal('platform'));

// Stub so the prefix is visibly live. No auth, no membership, no database.
platformRoutes.get('/', (_req, res) => {
  res.json({ portalType: 'platform', status: 'not_yet_available' });
});
