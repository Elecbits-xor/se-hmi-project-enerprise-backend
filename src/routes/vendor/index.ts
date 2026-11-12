import { Router } from 'express';
import { vendorAskAiRoutes } from '../../features/ask-ai/index.js';
import { vendorAssemblyRoutes } from '../../features/assembly/index.js';
import {
  vendorBoxbuildIntakeRoutes,
  vendorBoxbuildRoutes,
} from '../../features/boxbuild/index.js';
import { authRoutes } from '../../features/auth/index.js';
import { billingRoutes } from '../../features/billing/index.js';
import { orgTermsRoutes } from '../../features/org-terms/index.js';
import { vendorChatRoutes } from '../../features/chat/index.js';
import { vendorSourcingRoutes } from '../../features/sourcing/index.js';
import { submissionsRoutes } from '../../features/submissions/index.js';
import { containersRoutes } from '../../features/containers/index.js';
import { facilitiesRoutes, storageRoutes } from '../../features/facilities/index.js';
import { materialCategoriesRoutes } from '../../features/material-categories/index.js';
import { vendorFabRoutes } from '../../features/fab/index.js';
import { inventoryRoutes } from '../../features/inventory/index.js';
import {
  stockDemandRoutes,
  stockReservationRoutes,
  stockRoutes,
} from '../../features/stock/index.js';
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
  vendorCustomerInviteRoutes,
  vendorIncomingInviteRoutes,
} from '../../features/org-invites/index.js';
import {
  enableCustomerFaceRoutes,
  orgCreateRoutes,
  orgProfileRoutes,
} from '../../features/organizations/index.js';
import { vendorDocumentsRoutes } from '../../features/documents/index.js';
import { vendorOrdersRoutes } from '../../features/orders/index.js';
import { vendorUploadRoutes } from '../../features/uploads/index.js';
import { vendorPoPiRoutes } from '../../features/po-pi/index.js';
import { vendorPaymentRoutes } from '../../features/payments/index.js';
import { vendorCustomerRoutes } from '../../features/relationships/index.js';
import { vendorRfqRoutes } from '../../features/rfq/index.js';
import { vendorProjectScheduleRoutes } from '../../features/project-schedule/index.js';
import {
  vendorOverviewRoutes,
  vendorProfileRoutes,
} from '../../features/vendor-profile/index.js';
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
// Public, token-based invitation acceptance (the invitee has no membership yet). Which face
// they join is decided here by the tree (portalOf -> 'vendor'), since the invite records none.
vendorRoutes.use('/invitations', invitationPublicRoutes);
// Scoped by the bound portal, so this answers with the caller's vendor faces only.
vendorRoutes.use('/me', meRoutes);
// Create a new org (account-level: POST /orgs). Owner face = vendor here.
vendorRoutes.use('/orgs', orgCreateRoutes);

// --- Org-scoped (the vendor's OWN org). Only vendor-specific features mount here — NOT the
// customer project tables (those are org_id-scoped and would leak across faces, docs/14 D6).
// Assembly quoting is vendor-specific: the vendor acts as quoted_by_org on a customer project
// it was given the id for. `loadMembership` (per feature router) proves the vendor face.
const orgScoped = Router({ mergeParams: true });
orgScoped.use('/assembly', vendorAssemblyRoutes);
// Fab quoting is vendor-specific, same as assembly: the vendor prices a customer's fab project
// it was given the id for.
orgScoped.use('/fab', vendorFabRoutes);
// Elecbits' requirement intake: reviewing linked customers' box build DRAFTS and raising gap
// questions on them, gated to the Elecbits org itself rather than by an RFQ share (see the
// router). Mounted BEFORE `/boxbuild` so its paths are not first walked through that router's
// own authenticate + loadMembership, which would run them twice.
orgScoped.use('/boxbuild/intake', vendorBoxbuildIntakeRoutes);
// Box build quoting, the same gate as assembly and fab: the vendor prices a customer's box
// build it was shared. Each category is saved separately; the offer is forwarded whole.
orgScoped.use('/boxbuild', vendorBoxbuildRoutes);
// Component-sourcing quoting, the same shape as fab and assembly: the vendor prices a
// customer's BOM it was given the id for. Per LINE rather than per project, so the writes are
// bulk — see the router header.
/*
 * `/sourcing` — the name since the feature began sourcing mechanical and other materials,
 * not components alone.
 *
 * It was mounted a second time at `/component-sourcing` so the frontend could migrate on its
 * own release rather than ours. That alias is gone: the frontend builds every sourcing URL
 * from `/sourcing` and calls the old path nowhere, which is the condition the alias was
 * kept for.
 */
orgScoped.use('/sourcing', vendorSourcingRoutes);
// The vendor's RFQ inbox — projects customers have shared with this vendor org. Portal-specific
// (scoped by the vendor's own rfq_recipients rows), so no customer-face leak.
orgScoped.use('/rfq', vendorRfqRoutes);

// The PO→PI handshake (vendor side): PO inbox, respond to PO, issue PI. Gated by the RFQ share.
orgScoped.use('/po', vendorPoPiRoutes);
// What the customer has paid towards this vendor's orders. Read-only.
orgScoped.use('/payments', vendorPaymentRoutes);
// The orders this vendor must fulfil — the same rows the customer tree reads as its purchases,
// from the selling end. Safe on this tree WITHOUT a portal_type column, unlike the project tables
// docs/14 D6 warns about: every read is bounded by a PARTY of the order, so this tree matches on
// `seller_org_id` and the customer tree on `org_id`. A two-faced org sees its sales here and its
// purchases there, never the same row twice.
orgScoped.use('/orders', vendorOrdersRoutes);
// Project chat — the vendor's end, plus its per-project unread badge, both on one router (see
// chat.vendor.routes.ts). Same handlers as the customer tree (chat.controller.ts); the service
// gates on the RFQ share, so only a project actually given to this vendor is reachable.
orgScoped.use('/projects/:projectId/chat', vendorChatRoutes);
// Elecbits' Xoro switch on one project: one it owns, or one shared with it through an RFQ — the
// vendor side's relation, which is why it mounts here. The service refuses every other org.
orgScoped.use('/projects/:projectId/ask-ai', vendorAskAiRoutes);
// The vendor's own schedule on a project shared with it (docs/47). Gated on the RFQ share, like
// chat above.
orgScoped.use('/projects/:projectId/schedule', vendorProjectScheduleRoutes);
// The vendor org's own roster. Portal-specific, not a leak: members scopes by the caller's
// membership portalType (vendor here via loadMembership), so it lists the vendor face only.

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
// A vendor owner can enable the customer face on their own org (POST /enable-customer-face).
orgScoped.use(enableCustomerFaceRoutes);
// Partner invites this org sends — the mirror of the customer tree's /vendor-invites, sharing
// its controller. The portal bound above is what makes this side invite a CUSTOMER, so the
// two trees stay separate endpoints without a branch in a handler (features/org-invites).
orgScoped.use('/customer-invites', vendorCustomerInviteRoutes);
// Invites a member routed to THIS org, awaiting an owner. Our org was invited as a vendor, so
// the counterparty is the customer we'd gain.
orgScoped.use('/incoming-invites', vendorIncomingInviteRoutes);
// The customers sourcing from this vendor — the same org_relationships rows the customer tree
// reads as its vendor list, from the other end.
orgScoped.use('/customers', vendorCustomerRoutes);
// Files the vendor uploads for itself — KYC papers, certificates, whatever its profile
// references. Safe on this tree because `documents` carries a portal_type: every read is
// scoped by (org_id, portal_type), so a two-faced org's vendor side and customer side never
// see each other's files. Without that column this would be the leak docs/14 D6 warns about.
orgScoped.use('/uploads', vendorUploadRoutes);
orgScoped.use('/documents', vendorDocumentsRoutes);
// The vendor's own profile (create/read) — the sectioned vendor_profiles row + its service
// offerings. Owner-only to create; any vendor member can read.
orgScoped.use('/profile', vendorProfileRoutes);
// The vendor home page: counters and recent activity across the vendor modules. Its own mount,
// not under /profile, because it is gated on its own key rather than the profile's.
orgScoped.use('/overview', vendorOverviewRoutes);
// Owner-only member invitations for the vendor org (create/list/revoke). The acceptance side
// is the public /invitations tree above.
orgScoped.use('/invitations', invitationOwnerRoutes);
// The org's own parts inventory — the SAME router the customer tree mounts. Org-scoped, not
// portal-scoped: a vendor stocking parts to sell and a customer tracking parts it owns are one
// company's stock either way, so this is shared data like billing below, not a face-specific
// table. `inventory_items` carries no portal_type precisely because none is wanted here.
orgScoped.use('/inventory', inventoryRoutes);
// What the projects shared with this vendor need, held against its stock. Vendor-only (it is
// scoped by the RFQ share, which only this side has), so it is a router of its own under /stock
// rather than paths on the shared one — and mounted BEFORE it, so the more specific prefix wins.
orgScoped.use('/stock/demand', stockDemandRoutes);
// Stock the vendor sets aside by hand for projects shared with it. Before `/stock`, like demand.
orgScoped.use('/stock/reservations', stockReservationRoutes);
// What the org physically holds, and every movement that got it there. Mounted beside
// /inventory and shared for the same reason: one company's stock is one fact whichever face is
// looking at it, and nothing below reads portal_type.
orgScoped.use('/stock', stockRoutes);
// The org's sites and buildings — the SAME router the customer tree mounts, and shared for the
// same reason as inventory above: a vendor's warehouse and a customer's warehouse are one
// company's building, and `plants`/`warehouses` carry no portal_type because none is wanted.
orgScoped.use('/facilities', facilitiesRoutes);
// The storage grid inside those buildings (zone → aisle → rack → shelf → bin) — again the SAME
// router the customer tree mounts. A vendor picks and packs out of the same bins the customer
// face counts, and none of the five tables carries a portal_type.
orgScoped.use('/storage', storageRoutes);
// What the org files its materials under. Shared with the other tree: a category belongs to the
// org, and both faces store the same materials.
orgScoped.use('/material-categories', materialCategoriesRoutes);
// The carriers moving through that grid — the SAME router again, and shared for a sharper version of
// the same reason: a reel is one physical object with one code on it, and it is the vendor face that
// ships it out and the customer face that later counts it, so two lists of it would be two answers
// about one tray. Beside /storage, not under it, because a carrier moves and a grid level cannot.
orgScoped.use('/containers', containersRoutes);
// No /inwards here: receiving is mounted on the customer tree only, because nothing on this
// face creates a receipt yet (see features/inward/inward.routes.ts). It will belong here when
// the factory-side IQC flow or free-issue material lands.
// Billing profiles + shipping addresses (/billing-profiles, /addresses). Org-level, one legal
// identity per company (one GSTIN), so it's the SAME shared data as the customer face — the
// vendor needs it to supply its seller tax id on the PI. Mounted on both trees for that reason.
orgScoped.use(billingRoutes);
// The terms this org prints on the PIs it ISSUES (`sales`) — the kind is derived from the
// caller's portal inside the feature, not passed in here.
orgScoped.use('/terms', orgTermsRoutes);
// Feedback to the Elecbits team. The same router the customer tree mounts; the face a row
// records is the tree it arrives through, so a vendor member's reads `vendor`.
orgScoped.use('/submissions', submissionsRoutes);
// The org profile (Company tab) IS the org resource, answering at the org root
// (GET/PATCH /orgs/:orgId). Same shared company row as the customer face; per-route auth so
// it doesn't shadow the feature subpaths above.
orgScoped.use(orgProfileRoutes);
vendorRoutes.use('/orgs/:orgId', orgScoped);
