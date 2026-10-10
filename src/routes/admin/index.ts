import { Router } from 'express';
import { adminOverviewRoutes } from '../../features/admin-overview/index.js';
import { assemblyRoutes } from '../../features/assembly/index.js';
import { billingRoutes } from '../../features/billing/index.js';
import { boxbuildRoutes } from '../../features/boxbuild/index.js';
import { customerChatRoutes } from '../../features/chat/index.js';
import { fabRoutes } from '../../features/fab/index.js';
import { gerberRoutes } from '../../features/gerber/index.js';
import { paymentRoutes } from '../../features/payments/index.js';
import { pnpRoutes } from '../../features/pnp/index.js';
import { customerRfqRoutes } from '../../features/rfq/index.js';
import { adminOrganizationsRoutes } from '../../features/organizations/index.js';
import { authAdminRoutes } from '../../features/auth/index.js';
import { bomRoutes } from '../../features/bom/index.js';
import { capaRoutes } from '../../features/capa/index.js';
import { sourcingRoutes } from '../../features/sourcing/index.js';
import { containersRoutes } from '../../features/containers/index.js';
import { facilitiesRoutes, storageRoutes } from '../../features/facilities/index.js';
import { grnRoutes } from '../../features/grn/index.js';
import { inventoryRoutes } from '../../features/inventory/index.js';
import { inwardRoutes } from '../../features/inward/index.js';
import { iqcRoutes } from '../../features/iqc/index.js';
import { adminMeRoutes } from '../../features/me/index.js';
import { ncrRoutes } from '../../features/ncr/index.js';
import { ordersRoutes } from '../../features/orders/index.js';
import { adminPoPiRoutes, customerPoPiRoutes } from '../../features/po-pi/index.js';
import { adminProjectsRoutes } from '../../features/projects/index.js';
import { adminVendorInviteRoutes } from '../../features/org-invites/index.js';
import {
  adminCustomersRoutes,
  adminVendorsRoutes,
} from '../../features/relationships/index.js';
import { stockRoutes } from '../../features/stock/index.js';
import { uploadRoutes } from '../../features/uploads/index.js';
import { authenticate } from '../../middleware/authenticate.js';
import { withPortal } from '../../middleware/portal.js';
import {
  loadAdminOrgAccess,
  loadAdminSourcingAccess,
} from '../../middleware/authorize.js';

/**
 * Composition root for the **admin portal** — `/api/v1/admin`.
 *
 * The admin portal is how an org's own people run that org across both of its faces at once.
 * It is switched on per org with `organizations.admin_portal_enabled`, and everyone already
 * inside that org — through whichever face — may use it.
 *
 * ⚠ THIS TREE BINDS NO PORTAL, and that is deliberate. `admin` is a DOOR, not a membership
 * face: nobody holds an `admin` row in `memberships`, so there is nothing for `portalOf(req)`
 * to answer and no face for anything downstream to resolve. Calling `withPortal('admin')` here
 * would have meant widening `PortalType`, which is the union every chat side, invitation role
 * and permission lookup narrows from — none of which could say what `admin` means. The handlers
 * below therefore read no portal at all; see `SIGN_IN_PORTALS` for the type that does carry it.
 *
 * The same rule as the neutral tree, for the same reason: nothing mounted here may call
 * `portalOf(req)`.
 *
 * Not to be confused with `/platform`, which is cross-tenant god-mode over EVERY org on the
 * platform. An admin reaches only the orgs it already belongs to.
 *
 * This tree mounts `authAdminRoutes` rather than the `authRoutes` the customer and vendor trees
 * share: the same controller without `signup` and `confirm`, because the admin door must not be
 * self-servable (see auth.admin.routes.ts).
 *
 * The org-scoped tree has started. Its endpoints are the admin's OWN — not calls forwarded to
 * the customer and vendor trees — because those answer for one side each, and the console's
 * whole job is the union. `/orgs/:orgId/projects` is the worked example: one query, one page,
 * every row tagged with the side it came from.
 *
 * Still open: what `documents` (scoped by `(org_id, portal_type)`) means to a door with no face.
 */
export const adminRoutes = Router();

// --- Account-level: no org in context yet -----------------------------------
adminRoutes.use('/auth', authAdminRoutes);
// The orgs the caller may ADMINISTER. An empty list is the signal that the session, though
// valid, opens nothing here — the console's cue to send them back.
adminRoutes.use('/me', adminMeRoutes);
// Every org on the platform, for the console's org picker. Mounted before the `/orgs/:orgId/...`
// routers; `GET /orgs` has no id, so none of them would match it anyway.
adminRoutes.use('/orgs', adminOrganizationsRoutes);

// --- Org-scoped. `loadAdminOrgAccess` on each feature router proves the caller belongs to the
// org and that the console is switched on for it; the routers themselves bind no face, because
// the admin console exists to read BOTH of them.
adminRoutes.use('/orgs/:orgId/projects', adminProjectsRoutes);
// Both ends of the org's address book. The customer portal can only show vendors and the vendor
// portal only customers; an admin is neither face and sees both.
adminRoutes.use('/orgs/:orgId/customers', adminCustomersRoutes);
adminRoutes.use('/orgs/:orgId/vendors', adminVendorsRoutes);
// Invites that create those vendor links. Its own mount so `/:vendorOrgId` on the vendors
// router cannot swallow `vendor-invites`. The role is fixed to vendor inside the handlers.
adminRoutes.use('/orgs/:orgId/vendor-invites', adminVendorInviteRoutes);

/*
 * The org's own operations, on the routers the portals already use — not copies of them.
 *
 * Every router below says the same thing in its own header: its tables are scoped by `org_id`
 * with no `portal_type`, and nothing under it reads `req.portalType`. A warehouse is a warehouse
 * whichever face is looking at it, a GRN is written against a delivery rather than against a
 * face, and an NCR is raised on material. They were only ever on the customer tree because that
 * is the face that happened to need them first.
 *
 * So the admin console mounts them as they are. What makes that possible is `loadMembership`
 * standing aside behind `loadAdminOrgAccess`: each of these routers applies it internally, and
 * on a tree that binds no portal it would otherwise be a 500 (see middleware/authorize).
 *
 * The gate runs ONCE here rather than per router, which is also why these are grouped under a
 * sub-router instead of being listed beside the three above: ten mounts would otherwise mean ten
 * `findOrgMembership` queries' worth of middleware registered, and a request falling through to
 * the wrong one would be gated twice.
 *
 * ⚠ What is NOT here is as deliberate. `documents` is scoped by `(org_id, portal_type)`, so it
 * has no answer for a door with no face. `orders` and `po` resolve a SIDE from the caller's
 * membership — buyer on the customer tree, seller on the vendor tree — and the console is both,
 * so each needs a union of its own rather than a mount (the way the project list already does).
 */
const orgScoped = Router({ mergeParams: true });
orgScoped.use(authenticate, loadAdminOrgAccess);

// The parts the org holds, and every movement that got them there.
orgScoped.use('/inventory', inventoryRoutes);
orgScoped.use('/stock', stockRoutes);
// Its physical geography: sites and buildings, the grid inside them, and the carriers that move
// through it.
orgScoped.use('/facilities', facilitiesRoutes);
orgScoped.use('/storage', storageRoutes);
orgScoped.use('/containers', containersRoutes);
// Receiving: what was expected, what turned up, and the GRN that records it.
orgScoped.use('/inwards', inwardRoutes);
orgScoped.use('/grns', grnRoutes);
// Quality, in the order a problem travels: inspection, then the non-conformance it raises, then
// the corrective action that closes it out.
orgScoped.use('/iqc', iqcRoutes);
orgScoped.use('/ncrs', ncrRoutes);
orgScoped.use('/capas', capaRoutes);
/*
 * The two that are NOT shared routers, mounted here anyway because the gate above is what they
 * need.
 *
 * Both resolve a SIDE from the caller, and the console is both sides at once. `orders` learned a
 * third scope (`both`) and so mounts as it is — the same three reads, every row tagged with which
 * end this org is on. `po` could not: its four verbs are a party committing to something, so only
 * its LIST has an admin answer, and that list is its own router.
 */
orgScoped.use('/orders', ordersRoutes);
// Before `/po`, so the buyer's routes are not first walked through the admin read's router.
orgScoped.use('/po/buyer', customerPoPiRoutes);
orgScoped.use('/po', adminPoPiRoutes);
// The morning board. Counts come from the lists above; the only query of its own is
// consignments, which no module lists across both sides.
orgScoped.use('/overview', adminOverviewRoutes);

/*
 * Our own projects, worked from the console — every screen a project has on the customer tree:
 * the per-kind detail, quotations and payment flows (fab, assembly, box build), sending RFQs,
 * the Gerber and pick-and-place files, the PO→PI handshake, checkout, and the billing profiles
 * checkout reads. The same routers the customer tree mounts, so the same services and
 * repositories; `loadMembership` stands aside behind the gate above, and none of them reads
 * `req.portalType`. On a project in this org the console IS the buyer, which is the side all of
 * these act as.
 *
 * Two are not mounted as-is:
 *   - The buyer's PO routes go under `/po/buyer`. `/po` itself is the admin read of every
 *     agreement this org is a party to, either end (above), and its two GETs share paths with
 *     the buyer router, so the buyer's verbs get their own prefix rather than shadowing it.
 *   - Chat derives which side of a thread the caller is on from the portal, so it is stamped
 *     `customer` here: in its own project's chat this org speaks as the buyer.
 */
orgScoped.use('/fab', fabRoutes);
orgScoped.use('/assembly', assemblyRoutes);
orgScoped.use('/boxbuild', boxbuildRoutes);
orgScoped.use('/rfq', customerRfqRoutes);
orgScoped.use('/gerber-files', gerberRoutes);
orgScoped.use('/pnp-files', pnpRoutes);
orgScoped.use('/payments', paymentRoutes);
orgScoped.use(billingRoutes);
orgScoped.use('/projects/:projectId/chat', withPortal('customer'), customerChatRoutes);

/*
 * The customer's sourcing wizard, run from the console — for the admin's own org or any other.
 *
 * Upload, the saved BOM, and project create are the same routers the customer tree mounts; none
 * reads `req.portalType`, and `loadMembership` stands aside behind the admin gate, so the wizard
 * needs no second copy of the flow. `bomType` on the body is what separates an electronic BOM
 * (which needs a board count) from a mechanical or consumables one.
 *
 * They are mounted here with their own gate rather than under `orgScoped`: `loadAdminSourcingAccess`
 * also lets an admin act for an org they do not belong to (see middleware/authorize), and that
 * reach is meant for these three and nothing else on the tree. Mounted before `orgScoped`, which
 * would otherwise run the stricter gate first and refuse.
 */
adminRoutes.use(
  '/orgs/:orgId/uploads',
  authenticate,
  loadAdminSourcingAccess,
  uploadRoutes,
);
adminRoutes.use(
  '/orgs/:orgId/bom-files',
  authenticate,
  loadAdminSourcingAccess,
  bomRoutes,
);
// At both names, as on the customer tree: `/sourcing` is current, `/component-sourcing` the old
// path that existing clients still call.
for (const path of ['/orgs/:orgId/sourcing', '/orgs/:orgId/component-sourcing']) {
  adminRoutes.use(path, authenticate, loadAdminSourcingAccess, sourcingRoutes);
}
adminRoutes.use('/orgs/:orgId', orgScoped);
