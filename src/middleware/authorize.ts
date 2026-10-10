import type { Request, RequestHandler } from 'express';
import createError from 'http-errors';
import { createIdentityRepository } from '../features/auth/identity.repository.js';
import { createOrganizationsRepository } from '../features/organizations/organizations.repository.js';
import { createPermissionsRepository } from '../features/permissions/permissions.repository.js';
import { portalOf } from './portal.js';
import { isOwnerRole } from '../shared/constants/constants.js';
import type { PermissionKey } from '../shared/constants/permissions.js';
import { isUuid } from '../shared/helpers/helpers.js';

/**
 * Authorization middleware. Runs after `authenticate` and `withPortal`, on
 * org-scoped routes mounted under `/api/v1/<portal>/orgs/:orgId`.
 *
 *  - `loadMembership` resolves the caller's membership in the org named by `:orgId`, on
 *    the portal the route was mounted under, into `req.membership`. The membership
 *    comes from the database, never the token — so a client can't claim a role, act
 *    in an org it doesn't belong to, or act through a face it doesn't hold.
 *  - `requireOwner` gates a route to the org's owners. Must run after `loadMembership`.
 *  - `checkPermission(key)` gates a route on one permission from the catalogue, resolved
 *    from the caller's groups and inline grants. Must run after `loadMembership`.
 *
 * Roles are free text and grant nothing — `owner` is the single exception, and it bypasses
 * permission checks entirely rather than mapping to a permission set. So there is no
 * `requireRole('admin')` any more: a capability gate is `checkPermission`, and the only
 * role-shaped gate left is `requireOwner`.
 *
 * No portal-level guard exists to pair with these: a route a portal shouldn't reach simply
 * isn't mounted on that tree (see middleware/portal).
 */
export const loadMembership: RequestHandler = async (req, _res, next) => {
  if (!req.auth) throw createError(401, 'Not authenticated');

  /*
   * The admin console reaches this with the membership already resolved, and that is the one
   * case where this gate must stand aside rather than run.
   *
   * It is what lets the org-scoped feature routers — inventory, receiving, quality, the storage
   * grid — mount on `/admin/orgs/:orgId` as they are, instead of being forked per tree. Each of
   * them states in its own header that nothing below reads `req.portalType`, so the only thing
   * standing between them and the admin tree was this line: `portalOf` throws 500 on a tree that
   * binds no portal, and the admin tree deliberately binds none (see routes/admin).
   *
   * Standing aside is not a weakening. `loadAdminOrgAccess` proves MORE than this gate does — it
   * requires the org to have the console switched on as well as the caller to belong to it — and
   * it writes a real membership row, so `requireOwner` and `checkPermission` behind it read a
   * real face's role and grants rather than a synthetic one.
   *
   * Keyed on the flag rather than on `req.membership` being set, so only the gate that means
   * this can trigger it. A future middleware that happened to populate a membership would not
   * silently disable the portal check for every route behind it.
   */
  if (req.adminOrgAccess && req.membership) return next();

  const portalType = portalOf(req);

  const orgId = req.params.orgId;
  if (!orgId || !isUuid(orgId)) throw createError(400, 'Invalid organization id');

  const membership = await createIdentityRepository(req.db).findMembership(
    req.auth.userId,
    orgId,
    portalType,
  );
  // Same 403 whether the org doesn't exist, the caller isn't a member, or they're
  // only on the *other* portal — don't reveal which (no org or face enumeration).
  if (!membership) throw createError(403, 'Not a member of this organization');

  req.membership = {
    membershipId: membership.id,
    orgId: membership.orgId,
    portalType: membership.portalType,
    role: membership.role,
    // Resolved once here so nothing downstream re-implements the comparison, and so a
    // controller reading `isOwner` can never disagree with the gate that let it through.
    isOwner: isOwnerRole(membership.role),
    userName: membership.userName,
  };
  next();
};

/**
 * The portal-NEUTRAL counterpart of `loadMembership`, for routes under `/api/v1/orgs/:orgId` that
 * act for an org without binding a portal — asking the platform for a unit is the same act from
 * the customer face as from the vendor face. Resolves the caller's membership in `:orgId` through
 * EITHER face into `req.membership`.
 *
 * Only for routes that need membership and nothing more. Permissions are granted per face, so
 * `checkPermission` must not follow this gate: which face's grants would it read? A route that
 * needs a permission belongs on a portal tree.
 */
export const loadOrgMembership: RequestHandler = async (req, _res, next) => {
  if (!req.auth) throw createError(401, 'Not authenticated');

  const orgId = req.params.orgId;
  if (!orgId || !isUuid(orgId)) throw createError(400, 'Invalid organization id');

  const membership = await createIdentityRepository(req.db).findOrgMembership(
    req.auth.userId,
    orgId,
  );
  // Same 403 whether the org doesn't exist or the caller isn't in it — no org enumeration.
  if (!membership) throw createError(403, 'Not a member of this organization');

  req.membership = {
    membershipId: membership.id,
    orgId: membership.orgId,
    portalType: membership.portalType,
    role: membership.role,
    isOwner: isOwnerRole(membership.role),
    userName: membership.userName,
  };
  next();
};

/**
 * Owner gate. Owners are the org's administrators: they manage members, invitations, access
 * and the org profile, and they bypass `checkPermission` entirely.
 *
 * Kept as its own middleware rather than `checkPermission('org:administer')` because owner is
 * a property of the membership row, not a permission that can be granted — an owner is who
 * hands permissions out, so gating that on a grantable permission would be circular.
 */
export const requireOwner: RequestHandler = (req, _res, next) => {
  if (!req.membership) throw createError(403, 'No organization membership');
  if (!req.membership.isOwner) throw createError(403, 'Only an owner can do this');
  next();
};

/**
 * Permission gate. Allows the request when the caller's effective set contains `key`, and
 * otherwise answers 403. Always enforced — there is no rollout switch.
 *
 * The resolved set is memoised on the request (`req.permissions`), so a route carrying several
 * gates, or a controller that re-reads them, costs one recursive query rather than one per
 * gate. `undefined` there means "not resolved yet" and an empty Set means "resolved to
 * nothing" — they must not be conflated, or an owner (who resolves to nothing because the
 * check is skipped) would look like a cache miss on every gate.
 *
 * `legacyOwnerOnly` has no effect at runtime: the permission alone decides, which is what lets
 * an owner delegate these actions at all. It marks a route that was `requireOwner` before
 * permissions existed, so `validate:permissions` can check `standard-access` doesn't grant its
 * key by default.
 */
export const checkPermission =
  (key: PermissionKey, _options: { legacyOwnerOnly?: boolean } = {}): RequestHandler =>
  async (req, _res, next) => {
    if (!req.membership) throw createError(403, 'No organization membership');

    // Owners hold everything by definition, so resolving their set would be a wasted query
    // whose answer is ignored.
    if (req.membership.isOwner) return next();

    await resolveInto(req);
    if (req.permissions?.has(key)) return next();

    // warn, not error: a denial is a normal 4xx, but the key and member make a wrong route
    // map distinguishable from a member who genuinely lacks access.
    req.log.warn(
      {
        requiredPermission: key,
        membershipId: req.membership.membershipId,
        orgId: req.membership.orgId,
        portalType: req.membership.portalType,
        role: req.membership.role,
        method: req.method,
        path: req.originalUrl,
      },
      'permission check denied',
    );
    throw createError(403, 'You do not have permission for this action');
  };

/**
 * Resolves the caller's effective keys onto `req.permissions`, once per request. A route with
 * several gates, or a controller that re-reads them, costs one recursive query rather than one
 * per gate.
 */
const resolveInto = async (req: Request): Promise<void> => {
  if (req.permissions || !req.membership) return;
  const { membershipId, portalType } = req.membership;
  req.permissions = new Set(
    await createPermissionsRepository(req.db).resolveKeys(membershipId, portalType),
  );
};

/**
 * Platform (god-mode) gate for CROSS-ORG routes. The platform tree's routes carry no
 * `:orgId` in the path (they act across every org), so `loadMembership` can't run — this
 * resolves the caller's platform-portal membership into `req.membership` instead, so the
 * same `requireOwner` still gates the platform routes that are owner-only. 403 if they hold
 * no platform face.
 *
 * Platform access is NOT permission-resolved: the catalogue covers the two org faces only, so
 * `checkPermission` must never appear on this tree — holding a platform membership IS the
 * capability.
 *
 * TODO: once `organizations.is_platform_owner` exists, gate on that (the XOR org) rather
 * than `portal_type = 'platform'` alone — the portal says which door they came through, not
 * that they're trusted (see routes/platform/index.ts).
 */
export const loadPlatformMembership: RequestHandler = async (req, _res, next) => {
  if (!req.auth) throw createError(401, 'Not authenticated');
  // An unbound / non-platform tree mounted this by mistake — our bug, not the caller's.
  if (portalOf(req) !== 'platform') {
    throw createError(500, 'Route is not on the platform portal');
  }

  const membership = await createIdentityRepository(req.db).findPlatformMembership(
    req.auth.userId,
  );
  if (!membership) throw createError(403, 'No platform access');

  req.membership = {
    membershipId: membership.id,
    orgId: membership.orgId,
    portalType: membership.portalType,
    role: membership.role,
    isOwner: isOwnerRole(membership.role),
    userName: membership.userName,
  };
  next();
};

/**
 * The admin portal's org gate, for `/admin/orgs/:orgId/**`.
 *
 * Two facts, both from the database:
 *
 *   1. the org has `admin_portal_enabled` — the portal is switched on for it at all, and
 *   2. the caller holds a membership in that org, on ANY face.
 *
 * That second clause is the whole model. `admin` is not a membership face — nobody holds an
 * `admin` row — so this cannot use `loadMembership`, which resolves by portal. It resolves by
 * belonging instead: if you are inside the org and the org has the console on, the console is
 * yours. Which face you happen to hold decides nothing here, because the admin tree exists
 * precisely to show both.
 *
 * `req.membership` is still set, from whichever face answered — `findOrgMembership` picks
 * deterministically, so the same caller is recorded as the same membership every time — and
 * downstream writes therefore name a real membership, never a synthetic one pointing elsewhere.
 *
 * The 403 is deliberately the same whether the org does not exist, the portal is off, or the
 * caller is a stranger to it. Splitting them would let anyone probe which orgs exist.
 *
 * It also raises `req.adminOrgAccess`, which is what makes `loadMembership` stand aside behind
 * it. That is how the org-scoped feature routers — inventory, receiving, quality, the storage
 * grid — mount on this tree without being forked: each applies `loadMembership` of its own, and
 * on a tree that binds no portal that call would otherwise be a 500. See `loadMembership`.
 */
export const loadAdminOrgAccess: RequestHandler = async (req, _res, next) => {
  if (!req.auth) throw createError(401, 'Not authenticated');

  const orgId = req.params.orgId;
  if (!orgId || !isUuid(orgId)) throw createError(400, 'Invalid organization id');

  const org = await createOrganizationsRepository(req.db).findById(orgId);
  const membership = org?.adminPortalEnabled
    ? await createIdentityRepository(req.db).findOrgMembership(req.auth.userId, orgId)
    : undefined;

  if (!membership) throw createError(403, 'No admin access to this organization');

  req.membership = {
    membershipId: membership.id,
    orgId: membership.orgId,
    portalType: membership.portalType,
    role: membership.role,
    isOwner: isOwnerRole(membership.role),
    userName: membership.userName,
  };
  // Read by `loadMembership`, which stands aside when it sees it. Set only here.
  req.adminOrgAccess = true;
  next();
};

/**
 * The admin sourcing wizard's gate, for `/admin/orgs/:orgId/{uploads,bom-files,component-sourcing}`.
 *
 * An admin starts sourcing projects for ANY org on the platform, not only their own — the start
 * page lists every org — so this is `loadAdminOrgAccess` with one more way in:
 *
 *   - a member of the target org, with its console on, goes through `loadAdminOrgAccess` as is;
 *   - anyone else must administer some org (hold a seat in an admin-enabled org), and the target
 *     org must exist. They then act in it the way platform staff do through `loadTargetOrg`: the
 *     data is filed under the target org, and every write is attributed to their own admin seat.
 *
 * The acting membership is marked owner because the target org has no grants for an outsider to
 * resolve — without it every `checkPermission` behind this gate would refuse. That is why this
 * gate is mounted on the three sourcing routers only, and never on the general org-scoped tree:
 * owner-level reach into another tenant's inventory or quality records is not what it is for.
 * The face is `customer`, since a sourcing project is a buyer's project.
 *
 * Every cross-org pass is logged at info with both orgs and the acting seat.
 */
export const loadAdminSourcingAccess: RequestHandler = async (req, res, next) => {
  if (!req.auth) throw createError(401, 'Not authenticated');

  const orgId = req.params.orgId;
  if (!orgId || !isUuid(orgId)) throw createError(400, 'Invalid organization id');

  const identity = createIdentityRepository(req.db);
  const org = await createOrganizationsRepository(req.db).findById(orgId);
  if (
    org?.adminPortalEnabled &&
    (await identity.findOrgMembership(req.auth.userId, orgId))
  ) {
    return loadAdminOrgAccess(req, res, next);
  }

  const seat = org ? await identity.findAdminMembership(req.auth.userId) : undefined;
  // Same 403 for a missing org and a non-admin caller, so the gate cannot be used to probe ids.
  if (!seat) throw createError(403, 'No admin access to this organization');

  req.membership = {
    membershipId: seat.id,
    orgId,
    portalType: 'customer',
    role: seat.role,
    isOwner: true,
    userName: seat.userName,
  };
  req.adminOrgAccess = true;
  req.log.info(
    {
      userId: req.auth.userId,
      actingMembershipId: seat.id,
      actingOrgId: seat.orgId,
      targetOrgId: orgId,
      method: req.method,
      path: req.originalUrl,
    },
    'admin acting for another organization',
  );
  next();
};

/**
 * Platform org-target gate for the platform's org-scoped routes
 * (/platform/organizations/:orgId/...). Validates that `:orgId` names a real organization
 * and 404s if not, so every downstream handler can assume the target org exists — replacing
 * the per-service `orgs.findById` check. Runs after `loadPlatformMembership`.
 *
 * Not for the customer/vendor trees: there `loadMembership` already proves the org via the
 * caller's own membership. This is only for cross-org god-mode routes, where the org is named
 * in the path rather than tied to the caller.
 */
export const loadTargetOrg: RequestHandler = async (req, _res, next) => {
  const orgId = req.params.orgId;
  // Validate the shape before the query — a non-uuid would be a Postgres cast error, not a 404.
  if (!orgId || !isUuid(orgId)) throw createError(400, 'Invalid organization id');
  const org = await createOrganizationsRepository(req.db).findById(orgId);
  if (!org) throw createError(404, 'Organization not found');
  next();
};
