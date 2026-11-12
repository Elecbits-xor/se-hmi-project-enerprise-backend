import { Router } from 'express';
import { assemblyRoutes } from '../../features/assembly/index.js';
import { authRoutes } from '../../features/auth/index.js';
import { boxbuildRoutes } from '../../features/boxbuild/index.js';
import { billingRoutes } from '../../features/billing/index.js';
import { orgTermsRoutes } from '../../features/org-terms/index.js';
import { bomRoutes } from '../../features/bom/index.js';
import { customerChatRoutes } from '../../features/chat/index.js';
import { sourcingRoutes } from '../../features/sourcing/index.js';
import { documentsRoutes } from '../../features/documents/index.js';
import { fabRoutes } from '../../features/fab/index.js';
import { containersRoutes } from '../../features/containers/index.js';
import { facilitiesRoutes, storageRoutes } from '../../features/facilities/index.js';
import { materialCategoriesRoutes } from '../../features/material-categories/index.js';
import { gerberRoutes } from '../../features/gerber/index.js';
import { inventoryRoutes } from '../../features/inventory/index.js';
import { stockRoutes } from '../../features/stock/index.js';
import { grnRoutes } from '../../features/grn/index.js';
import { inwardRoutes } from '../../features/inward/index.js';
import { iqcRoutes } from '../../features/iqc/index.js';
import { ncrRoutes } from '../../features/ncr/index.js';
import { capaRoutes } from '../../features/capa/index.js';
import {
  invitationOwnerRoutes,
  invitationPublicRoutes,
} from '../../features/invitations/index.js';
import { meRoutes } from '../../features/me/index.js';
import { membersRoutes } from '../../features/members/index.js';
import {
  notificationInboxRoutes,
  notificationSettingsRoutes,
} from '../../features/notifications/index.js';
import {
  memberAccessRoutes,
  permissionGroupsRoutes,
  permissionsRoutes,
} from '../../features/permissions/index.js';
import {
  customerIncomingInviteRoutes,
  customerVendorInviteRoutes,
} from '../../features/org-invites/index.js';
import {
  enableVendorFaceRoutes,
  orgCreateRoutes,
  orgProfileRoutes,
} from '../../features/organizations/index.js';
import { ordersRoutes } from '../../features/orders/index.js';
import { paymentRoutes } from '../../features/payments/index.js';
import { pnpRoutes } from '../../features/pnp/index.js';
import { customerPoPiRoutes } from '../../features/po-pi/index.js';
import { projectReferenceRoutes } from '../../features/project-references/index.js';
import { projectScheduleRoutes } from '../../features/project-schedule/index.js';
import { projectsRoutes } from '../../features/projects/index.js';
import { customerVendorRoutes } from '../../features/relationships/index.js';
import { customerRfqRoutes } from '../../features/rfq/index.js';
import { submissionsRoutes } from '../../features/submissions/index.js';
import { uploadRoutes } from '../../features/uploads/index.js';
import { withPortal } from '../../middleware/portal.js';

/**
 * Composition root for the **customer portal** — the complete API under
 * `/api/v1/customer`, and the only tree built out today.
 *
 * `withPortal` runs before any feature mounts, so nothing below is reachable
 * without the portal bound; everything portal-aware downstream reads it from
 * `req.portalType` rather than from the client.
 *
 * The routers mounted here are shared, not customer-specific — the vendor tree
 * mounts the same `authRoutes` object and it behaves correctly there. Divergence
 * happens by mounting something different, never by branching in a handler: the
 * platform tree needs auth without self-service signup, so it mounts a narrower
 * router (`authPlatformRoutes`) rather than teaching this one about portals.
 *
 * The mount list is also the boundary between portals: a feature not on the vendor
 * tree doesn't exist there, so denial is a 404 from the route table rather than a
 * runtime guard someone must remember to add. That's what keeps the faces apart
 * while feature tables are still scoped by `org_id` alone (docs/14 D6).
 */
export const customerRoutes = Router();

customerRoutes.use(withPortal('customer'));

// --- Account-level: no org in context yet -----------------------------------
customerRoutes.use('/auth', authRoutes);
// Public, token-based invitation acceptance (the invitee has no membership yet).
customerRoutes.use('/invitations', invitationPublicRoutes);

customerRoutes.use('/me', meRoutes);
// Create a new org (account-level: POST /orgs, no :orgId). Shares the /orgs prefix with the
// org-scoped tree below; its per-route auth means it doesn't interfere with /orgs/:orgId.
customerRoutes.use('/orgs', orgCreateRoutes);

// --- Org-scoped features. mergeParams so nested routers see `:orgId`. --------
const orgScoped = Router({ mergeParams: true });
// Project chat: threads, history, read-tracking, sending, and the per-project unread badge —
// all on one router (see chat.routes.ts), the counterparty named in the SEND body now
// (`{ type, counterpartyOrgId }`) rather than in the URL.
//
// Mounted BEFORE `/projects` deliberately. `use('/projects', …)` matches on PREFIX, so with the
// other order a chat request would enter projectsRoutes first, run its router-level
// `authenticate` + `loadMembership`, fail to match any route there, fall through, and then run
// both again here — two membership lookups per message. Matching the specific path first avoids
// that, the same reason orgProfileRoutes is mounted ahead of billing further down.
orgScoped.use('/projects/:projectId/chat', customerChatRoutes);
// Ahead of `/projects` for the same reason as the chat router above — a prefix match would
// otherwise run authenticate + loadMembership twice on every call.
orgScoped.use('/projects/:projectId/references', projectReferenceRoutes);
// The vendors' schedules on this project, read-only here (docs/47). Ahead of `/projects` too.
orgScoped.use('/projects/:projectId/schedule', projectScheduleRoutes);
orgScoped.use('/projects', projectsRoutes);
/*
 * `/sourcing` — the name since the feature began sourcing mechanical and other materials,
 * not components alone.
 *
 * It was mounted a second time at `/component-sourcing` so the frontend could migrate on its
 * own release rather than ours. That alias is gone: the frontend builds every sourcing URL
 * from `/sourcing` and calls the old path nowhere, which is the condition the alias was
 * kept for.
 */
orgScoped.use('/sourcing', sourcingRoutes);
orgScoped.use('/assembly', assemblyRoutes);
orgScoped.use('/fab', fabRoutes);
orgScoped.use('/boxbuild', boxbuildRoutes);
// Cross-org RFQ sharing: which vendors a project is shared with. Customer tree only — the
// vendor-facing inbox/view mounts on the vendor tree.
orgScoped.use('/rfq', customerRfqRoutes);
// The PO→PI commercial handshake (customer side): issue PO, respond to PI, list.
orgScoped.use('/po', customerPoPiRoutes);
orgScoped.use('/invitations', invitationOwnerRoutes);

// Member access editing shares the /members prefix with the roster, so it mounts FIRST: its
// auth is per-route, and matching the specific paths here keeps a roster request from running
// loadMembership twice on its way through (see permissions.routes.ts).
orgScoped.use('/members', memberAccessRoutes);
orgScoped.use('/members', membersRoutes);
// The permission catalogue and the caller's own keys. Any member, not owner-only —
// `/permissions/me` is what the client's useMyPermissions reads.
orgScoped.use('/permissions', permissionsRoutes);
// The caller's own notification inbox in this org (docs/42). Any member; rows are per membership.
orgScoped.use('/notifications', notificationInboxRoutes);
orgScoped.use('/notification-settings', notificationSettingsRoutes);
// Role templates: this org's custom permission groups, built once and assigned by reference.
orgScoped.use('/permission-groups', permissionGroupsRoutes);
// A customer owner can enable the vendor face on their own org (POST /enable-vendor-face).
orgScoped.use(enableVendorFaceRoutes);
// The live vendor links (list + remove). Adding one isn't here — see /vendor-invites.
orgScoped.use('/vendors', customerVendorRoutes);
// Partner invites this org sends. The portal bound above is what makes this side invite a
// VENDOR; the vendor tree's mirror lives in org-invites.vendor.routes.ts.
orgScoped.use('/vendor-invites', customerVendorInviteRoutes);
// Invites a member routed to THIS org, awaiting an owner. Here the face is not inverted: our
// org was invited as a customer, so the counterparty is the vendor we'd gain.
orgScoped.use('/incoming-invites', customerIncomingInviteRoutes);
orgScoped.use('/uploads', uploadRoutes);
orgScoped.use('/bom-files', bomRoutes);
orgScoped.use('/gerber-files', gerberRoutes);
orgScoped.use('/pnp-files', pnpRoutes);
// Every uploaded file the org has, whatever its type — the general store, plus a mirrored
// row for each BOM / Gerber / PnP so one query answers "all the paperwork for this project".
// Customer tree only, for the same reason as its neighbours above: the table is scoped by
// org_id alone, so mounting it on the vendor tree would expose the customer face's files to
// a vendor-face member of a two-faced org (docs/14 D6).
orgScoped.use('/documents', documentsRoutes);
// The org's own parts inventory. Genuinely shared rather than portal-specific — one
// company's stock is one fact whichever face is looking at it — so the same router mounts
// on the vendor tree too, alongside billing profiles and addresses (docs/14 D6).
orgScoped.use('/inventory', inventoryRoutes);
// What the org physically holds, and every movement that got it there. Mounted beside
// /inventory and shared for the same reason: one company's stock is one fact whichever face is
// looking at it, and nothing below reads portal_type.
orgScoped.use('/stock', stockRoutes);
// The org's physical geography: the sites it operates and the buildings in them. Shared for the
// same reason as inventory — a plant is a plant whichever face is looking at it, and neither
// table carries a portal_type — so the vendor tree mounts this same router.
orgScoped.use('/facilities', facilitiesRoutes);
// The grid inside a building: zone → aisle → rack → shelf → bin. Mounted beside /facilities
// rather than under it because a zone is addressed by its own id, not by walking down from the
// warehouse in the path — and shared with the vendor tree for the same reason /facilities is.
orgScoped.use('/storage', storageRoutes);
// What the org files its materials under. Shared with the other tree: a category belongs to the
// org, and both faces store the same materials.
orgScoped.use('/material-categories', materialCategoriesRoutes);
// The movable carriers that travel through that grid — trays, reels, tubes, totes, pallets. Beside
// /storage rather than under it because a carrier is not a sixth level of the grid: it is in one bin
// today and on the line tomorrow, so it is addressed by the code printed on it. Shared with the
// vendor tree for the same reason /storage is.
orgScoped.use('/containers', containersRoutes);
// The receiving dock — deliveries the org expects, what turned up, and the transitions between.
// Customer tree only for now, though `inwards` is scoped by org_id with no portal_type, so the
// vendor face can mount it whenever something there needs to receive.
orgScoped.use('/inwards', inwardRoutes);
// The GRN document — its own feature, with its own tables, number series and lifecycle. Mounted
// alongside rather than under /inwards because it is read and transitioned by its own number.
orgScoped.use('/grns', grnRoutes);
// Incoming Quality Control (IQC) — settings, sampling plans, checklists, and defect catalog.
orgScoped.use('/iqc', iqcRoutes);
// Non-Conformance Reports (NCR) — material defects, quarantine holds, and dispositions
orgScoped.use('/ncrs', ncrRoutes);
// Corrective and Preventive Actions (CAPA) — root cause 5-Why, containment, and action plans
orgScoped.use('/capas', capaRoutes);
orgScoped.use('/payments', paymentRoutes);
// The goods view of the same orders payments creates: where each one stands, what has shipped.
// Its own mount rather than a path under /payments, because "what did I buy and where is it"
// outlives the checkout that produced it (docs/28).
orgScoped.use('/orders', ordersRoutes);
orgScoped.use('/submissions', submissionsRoutes);
// The org profile itself (Company tab) IS the org resource, so it answers at the org
// root: GET/PATCH /orgs/:orgId. Mounted BEFORE billing (the other root-mounted router)
// and using per-route auth so the org-root request matches here without first falling
// through billing's router-level middleware — see organizations.routes.ts.
orgScoped.use(orgProfileRoutes);
// Billing profiles + shipping addresses define their own paths (/billing-profiles,
// /addresses), so mount at the org root.
orgScoped.use(billingRoutes);
// The terms this org prints on the POs it RAISES. Which KIND that is (`purchase`) is derived
// from the caller's portal inside the feature, not passed in here — see org-terms.routes.ts.
orgScoped.use('/terms', orgTermsRoutes);

customerRoutes.use('/orgs/:orgId', orgScoped);
