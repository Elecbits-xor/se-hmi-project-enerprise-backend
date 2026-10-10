import type { Request, Response } from 'express';
import createError from 'http-errors';
import { portalOf } from '../../middleware/portal.js';
import { createOrganizationsRepository } from './organizations.repository.js';
import type {
  CreateOrgInput,
  ListOrganizationsQuery,
  SetAdminPortalInput,
  UpdateOrgProfileInput,
} from './organizations.schema.js';
import { createOrganizationsService } from './organizations.service.js';

/** Composition root: wire the service with the repository bound to the request-scoped db. */
const service = (req: Request) =>
  createOrganizationsService({ repo: createOrganizationsRepository(req.db) });

/**
 * HTTP layer for platform organization administration. The route chain has authenticated
 * the caller, loaded their platform membership (the god-mode gate), and validated the
 * query — so here we just delegate.
 */
export const organizationsController = {
  listOrganizations: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');

    // Parsed + defaulted by validateQuery (see the route).
    const query: ListOrganizationsQuery = res.locals.query;
    res.json(await service(req).listOrganizations(query));
  },

  // Platform staff switching an org's admin console. The org is the one in the path, confirmed to
  // exist by loadTargetOrg; the actor is the caller's platform membership, logged for the record.
  setAdminPortal: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');

    const { orgId } = req.params;
    const { enabled }: SetAdminPortalInput = req.body;
    const result = await service(req).setAdminPortal(orgId, enabled);
    req.log.info(
      {
        orgId,
        adminPortalEnabled: result.adminPortalEnabled,
        actorMembershipId: req.membership.membershipId,
        actorUserId: req.auth?.userId,
      },
      'admin portal switched',
    );
    res.json(result);
  },

  // Admin console org picker: platform-wide, so the caller's admin access is checked against the
  // user in the verified token, never anything in the request.
  listOrganizationsForAdmin: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth) throw createError(401, 'Not authenticated');

    const query: ListOrganizationsQuery = res.locals.query;
    const result = await service(req).listOrganizationsForAdmin(req.auth.userId, query);
    // A cross-tenant read, so it is logged at info rather than left implicit.
    req.log.info(
      { userId: req.auth.userId, total: result.pagination.total },
      'admin listed all organizations',
    );
    res.json(result);
  },

  // Own-org profile: scoped by the caller's membership orgId (set by loadMembership from
  // the path), never a client-supplied field — so a caller only ever reads/writes their own.
  getOrg: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(await service(req).getOrgProfile(req.membership.orgId));
  },

  updateOrg: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const patch: UpdateOrgProfileInput = req.body;
    res.json(await service(req).updateOrgProfile(req.membership.orgId, patch));
  },

  // Create a new org for the authenticated caller — account-level (no membership yet); the
  // owner face is the portal this request arrived on (portalOf), never a client field.
  createOrg: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth) throw createError(401, 'Not authenticated');
    const data: CreateOrgInput = req.body;
    const org = await service(req).createOrg(req.auth.userId, portalOf(req), data);
    res.status(201).json(org);
  },

  // Enable a second face on the org the caller owns. `loadMembership` + `requireOwner`
  // proved they own the CURRENT face; the target face is fixed by the route (opposite of it).
  enableVendorFace: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth || !req.membership)
      throw createError(403, 'No organization membership');
    res
      .status(201)
      .json(
        await service(req).enableFace(req.auth.userId, req.membership.orgId, 'vendor'),
      );
  },

  enableCustomerFace: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth || !req.membership)
      throw createError(403, 'No organization membership');
    res
      .status(201)
      .json(
        await service(req).enableFace(req.auth.userId, req.membership.orgId, 'customer'),
      );
  },
};
