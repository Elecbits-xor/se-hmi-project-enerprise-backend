import { Router } from 'express';
import { authLookupRoutes } from '../../features/auth/index.js';
import { mfaRoutes } from '../../features/mfa/index.js';
import { mpnRoutes } from '../../features/mpn/index.js';

/**
 * Composition root for the PORTAL-NEUTRAL routes — endpoints that bind no portal because they
 * belong to every front door equally, so a portal prefix would be arbitrary. Mounted above
 * the customer/vendor/platform trees (see routes/index.ts). Nothing here may call
 * `portalOf(req)` (no portal is bound); a handler that needs the front door belongs on a
 * portal tree instead. Kept as its own tree — rather than inlined in routes/index.ts — to
 * mirror the portal composition roots, so a route that belongs to no single portal has an
 * obvious home.
 *
 *   /auth   pre-login questions asked BEFORE a front door is chosen (email lookup).
 *   /mpn    a lookup against the shared components catalog — authenticated but not
 *           org-scoped and not portal-specific, so both customer and platform call it.
 *   /mfa    TOTP two-factor auth for the caller's own account — self-scoped (a user
 *           can only touch their own MFA), so it belongs to every front door equally
 *           rather than to one portal.
 */
export const neutralRoutes = Router();

neutralRoutes.use('/auth', authLookupRoutes);
neutralRoutes.use('/mpn', mpnRoutes);
neutralRoutes.use('/mfa', mfaRoutes);
