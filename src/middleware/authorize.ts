import type { Request, RequestHandler } from 'express';
import createError from 'http-errors';
import { createIdentityRepository } from '../features/auth/identity.repository.js';
import { createOrganizationsRepository } from '../features/organizations/organizations.repository.js';
import { createPermissionsRepository } from '../features/permissions/permissions.repository.js';
import { portalOf } from './portal.js';
import { env } from '../config/env.js';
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
 * Permission gate. Allows the request when the caller's effective set contains `key`.
 *
 * Behaviour follows `PERMISSIONS_MODE`, which is what makes this deployable before the data
 * is ready:
 *  - `off`     — no resolution, no check. Only `legacyOwnerOnly` routes still refuse
 *                non-owners, so authorization is exactly what it was before this middleware.
 *  - `shadow`  — resolve and evaluate, log what WOULD be denied, then allow. This is how we
 *                learn whether the route-to-permission map and the backfill agree with how
 *                the product is actually used, without locking anyone out to find out.
 *  - `enforce` — a missing permission is a 403.
 *
 * The resolved set is memoised on the request (`req.permissions`), so a route carrying several
 * gates, or a controller that re-reads them, costs one recursive query rather than one per
 * gate. `undefined` there means "not resolved yet" and an empty Set means "resolved to
 * nothing" — they must not be conflated, or an owner (who resolves to nothing because the
 * check is skipped) would look like a cache miss on every gate.
 *
 * `legacyOwnerOnly` marks a route that was `requireOwner` before permissions existed. Until
 * the mode reaches `enforce`, such a route keeps its owner gate: `off` and `shadow` must not
 * change who gets through, and without this a non-owner would reach every formerly owner-only
 * route the moment the key replaced the gate. In `enforce` the permission alone decides, which
 * is what lets an owner delegate those actions at all.
 */
export const checkPermission =
  (key: PermissionKey, options: { legacyOwnerOnly?: boolean } = {}): RequestHandler =>
  async (req, _res, next) => {
    if (!req.membership) throw createError(403, 'No organization membership');

    // Owners hold everything by definition, so resolving their set would be a wasted query
    // whose answer is ignored.
    if (req.membership.isOwner) return next();

    const mode = env.permissionsMode;
    if (options.legacyOwnerOnly && mode !== 'enforce') {
      if (mode === 'shadow') {
        // Still worth the shadow log: it shows whether the grant would have let them in once
        // the owner gate lifts, which is exactly what reviewing shadow is for.
        await resolveInto(req);
        if (!req.permissions?.has(key)) logShadowDenial(req, key);
      }
      throw createError(403, 'Only an owner can do this');
    }

    if (mode === 'off') return next();

    await resolveInto(req);
    if (req.permissions?.has(key)) return next();

    if (mode === 'shadow') {
      logShadowDenial(req, key);
      return next();
    }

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
 * Only would-be denials are logged: an allow is the normal case and would bury them. Enough
 * context to answer "which route, which key, which member" — the whole point of shadow is
 * telling a wrong route map apart from a member who genuinely lacks access.
 */
const logShadowDenial = (req: Request, key: string): void => {
  req.log.warn(
    {
      requiredPermission: key,
      membershipId: req.membership?.membershipId,
      orgId: req.membership?.orgId,
      portalType: req.membership?.portalType,
      role: req.membership?.role,
      method: req.method,
      path: req.originalUrl,
    },
    'permission check would deny (shadow mode)',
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
