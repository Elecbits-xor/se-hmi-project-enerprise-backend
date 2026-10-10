import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createOrgInvitesRepository } from './org-invites.repository.js';
import type {
  AcceptInviteInput,
  CreateOrgInviteInput,
  ListInviteQueueQuery,
  ListSentInvitesQuery,
} from './org-invites.schema.js';
import { createOrgInvitesService, inviteeRoleFor } from './org-invites.service.js';

/** Composition root: wire the service with the repository bound to the request-scoped db. */
const service = (req: Request) =>
  createOrgInvitesService({ repo: createOrgInvitesRepository(req.db) });

/**
 * The INVITER's org + face + acting member, read from the membership `loadMembership`
 * resolved. Both the org and the face come from the database, never from the request body,
 * so a caller can't invite on behalf of another org or through a face it doesn't hold. The
 * face is inverted here: a customer invites a vendor.
 */
const inviterContext = (req: Request) => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return {
    inviterOrgId: req.membership.orgId,
    inviteeRole: inviteeRoleFor(req.membership.portalType),
    invitedByMembershipId: req.membership.membershipId,
  };
};

/**
 * The admin console inviting a VENDOR.
 *
 * `inviteeRoleFor` inverts `membership.portalType`, and `findOrgMembership` picks the customer
 * face before the vendor face. On this door that would invite customers whenever the caller
 * happens to hold a vendor membership. The console's vendor page is inviting vendors, so the
 * role is fixed here. The membership id is still the real row `loadAdminOrgAccess` resolved.
 */
const adminVendorInviterContext = (req: Request) => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return {
    inviterOrgId: req.membership.orgId,
    inviteeRole: 'vendor' as const,
    invitedByMembershipId: req.membership.membershipId,
  };
};

/**
 * The INVITEE acting on their own behalf. Keyed by the authenticated email rather than an org,
 * because an invite can reach someone who has no membership yet — which is the whole reason
 * this side of the feature is portal-neutral.
 */
const inviteeContext = (req: Request) => {
  if (!req.auth) throw createError(401, 'Not authenticated');
  return { userId: req.auth.userId, email: req.auth.email };
};

/**
 * An OWNER acting for the org an invite was routed to. Note the face is NOT inverted here:
 * an org invited as a vendor answers on its own vendor tree, so `invitee_role` equals the
 * caller's own portal.
 */
const ownerContext = (req: Request) => {
  if (!req.membership) throw createError(403, 'No organization membership');
  const { portalType } = req.membership;
  if (portalType === 'platform') {
    throw createError(500, 'Partner invites are not available on this portal');
  }
  return {
    orgId: req.membership.orgId,
    inviteeRole: portalType,
    membershipId: req.membership.membershipId,
  };
};

/** Path-param invite id, validated before it reaches a query. */
const inviteId = (req: Request): string => {
  const { id } = req.params;
  if (!isUuid(id)) throw createError(400, 'Invalid invite id');
  return id;
};

/**
 * HTTP layer for partner invites. The route chain has authenticated the caller, loaded any
 * membership (org + face), checked the role, and validated the body/query — so here we just
 * build the right context for who is acting and delegate.
 */
export const orgInvitesController = {
  // --- Inviter side (org-scoped, both trees) --------------------------------
  createInvite: async (req: Request, res: Response): Promise<void> => {
    const input: CreateOrgInviteInput = req.body;
    res.status(201).json(await service(req).createInvite(inviterContext(req), input));
  },

  listSentInvites: async (req: Request, res: Response): Promise<void> => {
    const query: ListSentInvitesQuery = res.locals.query;
    res.json(await service(req).listSentInvites(inviterContext(req), query));
  },

  revokeInvite: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).revokeInvite(inviterContext(req), inviteId(req)));
  },

  // Admin console. Same service, invitee role fixed to vendor. See adminVendorInviterContext.
  createAdminVendorInvite: async (req: Request, res: Response): Promise<void> => {
    const input: CreateOrgInviteInput = req.body;
    res
      .status(201)
      .json(await service(req).createInvite(adminVendorInviterContext(req), input));
  },

  listAdminVendorInvites: async (req: Request, res: Response): Promise<void> => {
    const query: ListSentInvitesQuery = res.locals.query;
    res.json(await service(req).listSentInvites(adminVendorInviterContext(req), query));
  },

  revokeAdminVendorInvite: async (req: Request, res: Response): Promise<void> => {
    res.json(
      await service(req).revokeInvite(adminVendorInviterContext(req), inviteId(req)),
    );
  },

  // --- Invitee side (portal-neutral) ----------------------------------------
  listInbox: async (req: Request, res: Response): Promise<void> => {
    const query: ListInviteQueueQuery = res.locals.query;
    res.json(await service(req).listInbox(inviteeContext(req), query));
  },

  acceptInvite: async (req: Request, res: Response): Promise<void> => {
    const input: AcceptInviteInput = req.body;
    res.json(await service(req).acceptInvite(inviteeContext(req), inviteId(req), input));
  },

  rejectInvite: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).rejectInvite(inviteeContext(req), inviteId(req)));
  },

  // --- Owner side (org-scoped, both trees) ----------------------------------
  listIncoming: async (req: Request, res: Response): Promise<void> => {
    const query: ListInviteQueueQuery = res.locals.query;
    res.json(await service(req).listIncoming(ownerContext(req), query));
  },

  finalizeIncoming: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).finalizeIncoming(ownerContext(req), inviteId(req)));
  },

  declineIncoming: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).declineIncoming(ownerContext(req), inviteId(req)));
  },
};
