import type { RequestHandler } from 'express';
import createError from 'http-errors';
import { createIdentityRepository } from '../features/auth/identity.repository.js';
import type { Role } from '../shared/constants/constants.js';
import { isUuid } from '../shared/helpers/helpers.js';

/**
 * Authorization middleware. Runs after `authenticate`, on org-scoped routes
 * mounted under `/orgs/:orgId`.
 *
 *  - `loadMembership` resolves the caller's role **in the org named by the
 *    route** into `req.membership`. The org is taken from `:orgId`, and the
 *    membership (and thus the role) comes from the database, never the token —
 *    so a client can neither claim a role nor act in an org it doesn't belong to.
 *  - `requireRole(...roles)` gates a route to the listed roles (403 otherwise).
 *    Must run after `loadMembership`.
 */
export const loadMembership: RequestHandler = async (req, _res, next) => {
  if (!req.auth) throw createError(401, 'Not authenticated');

  const orgId = req.params.orgId;
  if (!orgId || !isUuid(orgId)) throw createError(400, 'Invalid organization id');

  const membership = await createIdentityRepository(req.db).findMembership(
    req.auth.userId,
    orgId,
  );
  // Same 403 whether the org doesn't exist or the caller just isn't a member —
  // don't reveal which (no org enumeration).
  if (!membership) throw createError(403, 'Not a member of this organization');

  req.membership = {
    membershipId: membership.id,
    orgId: membership.orgId,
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
