import type { Request, Response } from 'express';
import createError from 'http-errors';
import { portalOf } from '../../middleware/portal.js';
import { createInvitationsRepository } from './invitations.repository.js';
import { createInvitationsService } from './invitations.service.js';
import type {
  CreateInvitationInput,
  InvitationConfirmInput,
  InvitationSignupInput,
} from './invitations.schema.js';

const service = (req: Request) =>
  createInvitationsService({ repo: createInvitationsRepository(req.db) });

export const invitationsController = {
  // --- Owner, org-scoped (authenticate + loadMembership + requireRole('owner')) ---
  create: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const data: CreateInvitationInput = req.body;
    const invitation = await service(req).create(data, {
      orgId: req.membership.orgId,
      invitedByMembershipId: req.membership.membershipId,
    });
    res.status(201).json(invitation);
  },

  list: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(await service(req).list(req.membership.orgId));
  },

  revoke: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const invitation = await service(req).revoke(req.membership.orgId, req.params.id);
    res.json(invitation);
  },

  // --- Public / token ---------------------------------------------------------
  preview: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).preview(req.params.token));
  },

  // Existing user: authenticate ran, so req.auth is set. The tree this arrived on
  // decides which face they join — the invitation records none.
  accept: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth) throw createError(401, 'Not authenticated');
    const result = await service(req).acceptExisting(
      req.params.token,
      { userId: req.auth.userId, email: req.auth.email },
      portalOf(req),
    );
    res.json(result);
  },

  signup: async (req: Request, res: Response): Promise<void> => {
    const data: InvitationSignupInput = req.body;
    res.status(201).json(await service(req).signup(req.params.token, data));
  },

  confirm: async (req: Request, res: Response): Promise<void> => {
    const data: InvitationConfirmInput = req.body;
    res.json(await service(req).confirm(req.params.token, data, portalOf(req)));
  },
};
