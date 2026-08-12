import type { RequestHandler } from 'express';
import createError from 'http-errors';
import { createIdentityRepository } from '../features/auth/identity.repository.js';
import { createOrganizationsRepository } from '../features/organizations/organizations.repository.js';
import { portalOf } from './portal.js';
import type { Role } from '../shared/constants/constants.js';
import { isUuid } from '../shared/helpers/helpers.js';

/**
 * Authorization middleware. Runs after `authenticate` and `withPortal`, on
 * org-scoped routes mounted under `/api/v1/<portal>/orgs/:orgId`.
 *
 *  - `loadMembership` resolves the caller's role in the org named by `:orgId`, on
 *    the portal the route was mounted under, into `req.membership`. The membership
 *    comes from the database, never the token — so a client can't claim a role, act
 *    in an org it doesn't belong to, or act through a face it doesn't hold.
 *  - `requireRole(...roles)` gates a route to the listed roles (403 otherwise).
 *    Must run after `loadMembership`.
 *
 * No portal-level guard exists to pair with `requireRole`: a route a portal
 * shouldn't reach simply isn't mounted on that tree (see middleware/portal).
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
  };
  next();
};

export const requireRole =
  (...allowed: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.membership) throw createError(403, 'No organization membership');
    if (!allowed.includes(req.membership.role)) {
      throw createError(403, 'Insufficient role for this action');
    }
    next();
  };

/**
 * Platform (god-mode) gate for CROSS-ORG routes. The platform tree's routes carry no
 * `:orgId` in the path (they act across every org), so `loadMembership` can't run — this
 * resolves the caller's platform-portal membership into `req.membership` instead, so the
 * same `requireRole` still gates by their platform role. 403 if they hold no platform face.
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
