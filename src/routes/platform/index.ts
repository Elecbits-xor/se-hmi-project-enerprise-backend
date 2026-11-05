import { Router } from 'express';
import { authPlatformRoutes } from '../../features/auth/index.js';
import { meRoutes } from '../../features/me/index.js';
import { platformAssemblyRoutes } from '../../features/assembly/index.js';
import { platformFabRoutes } from '../../features/fab/index.js';
import { platformBomRoutes } from '../../features/bom/index.js';
import { platformChatRoutes } from '../../features/chat/index.js';
import { platformSourcingRoutes } from '../../features/sourcing/index.js';
import { platformGerberRoutes } from '../../features/gerber/index.js';
import { organizationsRoutes } from '../../features/organizations/index.js';
import { platformPnpRoutes } from '../../features/pnp/index.js';
import { platformProjectsRoutes } from '../../features/projects/index.js';
import { platformSubmissionsRoutes } from '../../features/submissions/index.js';
import {
  platformNotificationSettingsRoutes,
  platformRecipientPoliciesRoutes,
} from '../../features/notifications/index.js';
import { platformCatalogueRequestRoutes } from '../../features/catalogue-requests/index.js';
import { platformMslRoutes } from '../../features/msl/index.js';
import { platformDocumentKindRoutes } from '../../features/document-kind/index.js';
import { platformPackagingRoutes } from '../../features/packaging/index.js';
import { platformUomRoutes } from '../../features/uom/index.js';
import { platformUploadRoutes } from '../../features/uploads/index.js';
import { platformUsersRoutes } from '../../features/users/index.js';
import {
  platformOrgVendorProfileRoutes,
  platformVendorProfilesRoutes,
} from '../../features/vendor-profile/index.js';
import { withPortal } from '../../middleware/portal.js';

/**
 * Composition root for the **platform portal** (XOR staff) — `/api/v1/platform`.
 *
 * Account-level auth is live, but this tree mounts `authPlatformRoutes` rather than
 * the `authRoutes` the customer and vendor trees share: same controller, without
 * `signup` and `confirm`. A platform user signs in, refreshes, and changes their
 * password here; they cannot create an account. `signup` would have read 'platform'
 * from
 * `portalOf(req)`, so mounting it would hand a platform-faced membership to anyone
 * who can reach this prefix. Provisioning happens out-of-band instead.
 *
 * Keep that so. Even with signup gone, prefer gating god-mode on
 * `organizations.is_platform_owner` (the XOR org) once it exists, rather than on
 * `portal_type = 'platform'` alone — the portal says which front door someone came
 * through, not that they're trusted.
 *
 * The rest of this tree will diverge most rather than reusing the others: it
 * won't follow the `/orgs/:orgId` shape, because platform access is cross-org by
 * definition ("list every org", "act as org X"), so it gets routes with no org in
 * the path. That asymmetry is the main reason portal is a path prefix at all — a
 * header would have had nowhere to put them (docs/14 D1).
 *
 * What lands here next: `is_platform_owner`, the god-mode branch, `GET /orgs`,
 * the act-as tree, and the `audit_log` those acts require.
 */
export const platformRoutes = Router();

platformRoutes.use(withPortal('platform'));

// --- Account-level: no org in context yet -----------------------------------
platformRoutes.use('/auth', authPlatformRoutes);
// Scoped by the bound portal, so an empty membership list here is the signal that
// the caller — who may hold customer or vendor faces — has no platform access.
platformRoutes.use('/me', meRoutes);

// --- God-mode, cross-org. These gate on loadPlatformMembership (staff), not loadMembership
// (member of the org). Per-org inspection names the org in the path but is still authorized
// by platform access. The specific `/:orgId/projects` mount is listed BEFORE the bare
// `/organizations` list so the shared prefix doesn't run the list router's gate first.
// Chat (threads, history, sending, and the per-project unread badge, all on one router — see
// chat.platform.routes.ts) sits above `/organizations/:orgId/projects` for the same prefix
// reason: `use` matches on prefix, so the projects router would otherwise run its gate on every
// chat request first.
platformRoutes.use('/organizations/:orgId/projects/:projectId/chat', platformChatRoutes);
platformRoutes.use('/organizations/:orgId/projects', platformProjectsRoutes);
/*
 * `/sourcing` — the name since the feature began sourcing mechanical and other materials,
 * not components alone.
 *
 * It was mounted a second time at `/component-sourcing` so the frontend could migrate on its
 * own release rather than ours. That alias is gone: the frontend builds every sourcing URL
 * from `/sourcing` and calls the old path nowhere, which is the condition the alias was
 * kept for.
 */
platformRoutes.use('/organizations/:orgId/sourcing', platformSourcingRoutes);
platformRoutes.use('/organizations/:orgId/assembly', platformAssemblyRoutes);
platformRoutes.use('/organizations/:orgId/fab', platformFabRoutes);
platformRoutes.use('/organizations/:orgId/bom-files', platformBomRoutes);
platformRoutes.use('/organizations/:orgId/gerber-files', platformGerberRoutes);
platformRoutes.use('/organizations/:orgId/pnp-files', platformPnpRoutes);
platformRoutes.use('/organizations/:orgId/uploads', platformUploadRoutes);
platformRoutes.use(
  '/organizations/:orgId/vendor-profile',
  platformOrgVendorProfileRoutes,
);
platformRoutes.use('/organizations', organizationsRoutes);

// The user directory — every user with the orgs and faces they hold (no org in the path).
platformRoutes.use('/users', platformUsersRoutes);

// The vendor KYC review queue — every vendor org by review stage (no org in the path). Deciding
// on one is per-org, on `/organizations/:orgId/vendor-profile` above.
platformRoutes.use('/vendor-profiles', platformVendorProfilesRoutes);

// The staff inbox — submissions across all orgs (no org in the path).
platformRoutes.use('/submissions', platformSubmissionsRoutes);
// The platform-wide notification switches: categories and single events, for every org.
platformRoutes.use('/notification-settings', platformNotificationSettingsRoutes);
// Who receives each notification: the recipient strategies Elecbits chose, for every org.
platformRoutes.use('/notification-recipient-policies', platformRecipientPoliciesRoutes);

// The platform-wide catalogues — the units and the packagings — and the one queue of every org's
// requests for entries they lack. The platform is their only writer (no `:orgId`: they belong to
// no org).
platformRoutes.use('/uoms', platformUomRoutes);
// The forms material arrives in — a second list, the same shape as the units above.
platformRoutes.use('/packagings', platformPackagingRoutes);
// The moisture sensitivity levels. A transcription of J-STD-020, so it is written rarely — but it
// is written here, like the other two.
platformRoutes.use('/msl-levels', platformMslRoutes);
// What a file is labelled as — one list every organization files under, written only here.
platformRoutes.use('/document-kinds', platformDocumentKindRoutes);
// One queue for both: `kind` on each row says which list a decision writes to.
platformRoutes.use('/catalogue-requests', platformCatalogueRequestRoutes);
