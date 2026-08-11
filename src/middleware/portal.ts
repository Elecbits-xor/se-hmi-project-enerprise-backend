import type { Request, RequestHandler } from 'express';
import createError from 'http-errors';
import type { PortalType } from '../shared/constants/constants.js';

/**
 * Portal binding.
 *
 * `withPortal(portalType)` stamps the portal a request arrived through onto
 * `req.portalType`; each portal's composition root applies its own as its first
 * line. The value therefore comes from the route table, never from the client —
 * nothing to validate, nothing to spoof, and an unknown portal is just a 404.
 *
 * This is also why no `requirePortal(...)` guard exists: a route a portal
 * shouldn't reach isn't mounted on that tree.
 */
export const withPortal =
  (portalType: PortalType): RequestHandler =>
  (req, _res, next) => {
    req.portalType = portalType;
    next();
  };

/**
 * Read the portal a request arrived through. Needed anywhere a handler writes or
 * resolves a membership, since `memberships.portal_type` has no default.
 *
 * Throws 500, not 4xx: an unbound route means the router was mounted without
 * `withPortal` — our bug. Falling back to a default would silently attach someone
 * to the wrong face of an org.
 */
export const portalOf = (req: Request): PortalType => {
  if (!req.portalType) throw createError(500, 'Route is not bound to a portal');
  return req.portalType;
};
