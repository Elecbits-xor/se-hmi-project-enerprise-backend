import { Router } from 'express';
import { meAskAiRoutes } from '../../features/ask-ai/index.js';
import { authLookupRoutes } from '../../features/auth/index.js';
import { fxRoutes } from '../../features/fx/index.js';
import { mfaRoutes } from '../../features/mfa/index.js';
import { mpnRoutes } from '../../features/mpn/index.js';
import { catalogueRequestRoutes } from '../../features/catalogue-requests/index.js';
import { inviteInboxRoutes } from '../../features/org-invites/index.js';
import { documentKindRoutes } from '../../features/document-kind/index.js';
import { mslRoutes } from '../../features/msl/index.js';
import { packagingRoutes } from '../../features/packaging/index.js';
import { uomRoutes } from '../../features/uom/index.js';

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
 *   /fx     today's exchange rates, for showing a price in another currency. Not tenant
 *           data and not portal-specific — the customer converts for display, the vendor sees
 *           what its quote looks like to the buyer, and both read the same number.
 *   /mfa    TOTP two-factor auth for the caller's own account — self-scoped (a user
 *           can only touch their own MFA), so it belongs to every front door equally
 *           rather than to one portal.
 *   /invites the caller's partner-invite inbox. Neutral by necessity: an invite is addressed
 *           to a PERSON, who may connect through any of their faces — or hold none yet, which
 *           is exactly the case a portal-scoped mount would lock out.
 *   /packagings  the platform-wide list of forms material arrives in (reel, tray, box…).
 *           Read-only here, like /uoms, and for the same reason: one list, either face.
 *   /msl-levels  the moisture sensitivity levels a component can be classified at, and how
 *           long each may sit on the floor once its dry bag is opened. A published standard,
 *           read by both faces — the vendor who ships the reel and the customer who bakes it.
 *   /uoms   the platform-wide list of units — the same list for every org and either face, so
 *           no portal prefix could be right. Read-only here; the platform tree writes it.
 *   /orgs/:orgId/catalogue-requests  an org asking the platform for a unit or a packaging its
 *           lists lack. Org-scoped but face-less: loadOrgMembership accepts the caller's
 *           membership through either face.
 *   /me/ask-ai  the projects the signed-in user may use Xoro, the AI assistant, on. Every portal
 *           renders the widget, and the answer spans every face the person holds.
 */
export const neutralRoutes = Router();

neutralRoutes.use('/auth', authLookupRoutes);
neutralRoutes.use('/mpn', mpnRoutes);
neutralRoutes.use('/fx', fxRoutes);
neutralRoutes.use('/mfa', mfaRoutes);
neutralRoutes.use('/invites', inviteInboxRoutes);
neutralRoutes.use('/uoms', uomRoutes);
neutralRoutes.use('/packagings', packagingRoutes);
neutralRoutes.use('/msl-levels', mslRoutes);
neutralRoutes.use('/document-kinds', documentKindRoutes);
neutralRoutes.use('/orgs/:orgId/catalogue-requests', catalogueRequestRoutes);
neutralRoutes.use('/me/ask-ai', meAskAiRoutes);
