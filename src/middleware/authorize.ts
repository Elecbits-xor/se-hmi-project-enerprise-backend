import type { Request, RequestHandler } from 'express';
import createError from 'http-errors';
import { createIdentityRepository } from '../features/auth/identity.repository.js';
import { createOrganizationsRepository } from '../features/organizations/organizations.repository.js';
import { createPermissionsRepository } from '../features/permissions/permissions.repository.js';
import { createRelationshipsRepository } from '../features/relationships/relationships.repository.js';
import { portalOf } from './portal.js';
import { ORG_FACES, isOwnerRole } from '../shared/constants/constants.js';
import type { PermissionKey } from '../shared/constants/permissions.js';
import { isUuid } from '../shared/helpers/helpers.js';
import type { MembershipContext } from '../shared/types/types.js';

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
 * The admin tree's counterpart of `loadMembership` + `checkPermission`, for routes under
 * `/api/v1/admin/orgs/:orgId` that read an org's two faces as one.
 *
 * Resolves the caller's membership in `:orgId` on EACH org face and keeps the faces on which it
 * holds `key` (an owner holds everything), into `req.faceMemberships`. Each face is judged on
 * its own grants, exactly as its portal tree would judge it — so the console can reach nothing
 * the customer and vendor trees would not already hand the same session.
 *
 * 403 when no face qualifies, with the same message whether the caller is outside the org or
 * only lacks the permission, as `loadMembership` does.
 */
export const loadFaceMemberships =
  (key: PermissionKey): RequestHandler =>
  async (req, _res, next) => {
    if (!req.auth) throw createError(401, 'Not authenticated');

    const orgId = req.params.orgId;
    if (!orgId || !isUuid(orgId)) throw createError(400, 'Invalid organization id');

    const identity = createIdentityRepository(req.db);
    const permissions = createPermissionsRepository(req.db);
    const userId = req.auth.userId;

    const faces = await Promise.all(
      ORG_FACES.map(async (face): Promise<MembershipContext | null> => {
        const membership = await identity.findMembership(userId, orgId, face);
        if (!membership) return null;
        const isOwner = isOwnerRole(membership.role);
        if (!isOwner) {
          const keys = await permissions.resolveKeys(
            membership.id,
            membership.portalType,
          );
          if (!keys.includes(key)) return null;
        }
        return {
          membershipId: membership.id,
          orgId: membership.orgId,
          portalType: membership.portalType,
          role: membership.role,
          isOwner,
          userName: membership.userName,
        };
      }),
    );

    const granted = faces.filter((face): face is MembershipContext => face !== null);
    if (granted.length === 0) {
      req.log.warn(
        { requiredPermission: key, orgId, method: req.method, path: req.originalUrl },
        'admin face check denied',
      );
      throw createError(403, 'Not a member of this organization');
    }

    req.faceMemberships = granted;
    next();
  };

/**
 * Lets the admin console create a project FOR one of its customers on the existing customer
 * routes, instead of on an admin copy of each. Runs after `loadMembership`, on the routes that
 * opt in (uploads, BOM files, and the sourcing and fabrication creates).
 *
 * Without `?forOrgId=` — or naming the caller's own org — it does nothing. With it, the caller's
 * org must have the admin console on and an ACTIVE link to that customer; otherwise 403, the same
 * answer whether the org does not exist or is simply not theirs. On success the request acts on
 * the customer's org: `req.membership.orgId` becomes it, so the services below read and write
 * there unchanged, while the membership id stays the caller's own, so the permission gates still
 * judge the caller on its own grants. What it creates records no creator (`creatorMembershipId`),
 * as every project the backend makes itself does.
 *
 * Logged at info, since it is a write into another org: who acted, for whom, on which route.
 */
export const actForCustomer: RequestHandler = async (req, _res, next) => {
  if (!req.membership) throw createError(403, 'No organization membership');

  const forOrgId = req.query.forOrgId;
  if (forOrgId === undefined || forOrgId === req.membership.orgId) return next();
  if (typeof forOrgId !== 'string' || !isUuid(forOrgId)) {
    throw createError(400, 'Invalid forOrgId');
  }
  // A customer project only: the vendor face has nobody it may create projects for.
  if (req.membership.portalType !== 'customer') {
    throw createError(403, 'Projects are created for customers from the customer face');
  }

  const actingFromOrgId = req.membership.orgId;
  const isAllowed = await createRelationshipsRepository(req.db).canActForCustomer(
    actingFromOrgId,
    forOrgId,
  );
  if (!isAllowed) {
    req.log.warn(
      { actingFromOrgId, forOrgId, membershipId: req.membership.membershipId },
      'act for customer denied',
    );
    throw createError(403, 'Not one of your customers');
  }

  req.log.info(
    {
      actingFromOrgId,
      forOrgId,
      membershipId: req.membership.membershipId,
      method: req.method,
      path: req.originalUrl,
    },
    'acting for customer',
  );
  req.membership = { ...req.membership, orgId: forOrgId, actingFromOrgId };
  next();
};

/**
 * Who to record as the creator of something this request makes: the caller's membership, or
 * null when the request is acting for a customer (`actForCustomer`). The membership belongs to
 * another org, so naming it on the customer's project would credit someone the customer has
 * never heard of; a null creator reads as the backend's own, as copies and seeded rows do.
 */
export const creatorMembershipId = (req: Request): string | null => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return req.membership.actingFromOrgId ? null : req.membership.membershipId;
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
