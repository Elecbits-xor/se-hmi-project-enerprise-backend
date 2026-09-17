import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createMembersRepository } from '../members/members.repository.js';
import { createPermissionsRepository } from '../permissions/permissions.repository.js';
import { createPermissionsService } from '../permissions/permissions.service.js';
import { createInvitationsRepository } from './invitations.repository.js';
import { createInvitationsService } from './invitations.service.js';
import type {
  CreateInvitationInput,
  InvitationConfirmInput,
  InvitationSignupInput,
} from './invitations.schema.js';

const service = (req: Request) =>
  createInvitationsService({
    repo: createInvitationsRepository(req.db),
    permissions: createPermissionsService({
      repo: createPermissionsRepository(req.db),
      members: createMembersRepository(req.db),
    }),
  });

export const invitationsController = {
  // --- Owner, org-scoped (authenticate + loadMembership + requireOwner) ---
  create: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const data: CreateInvitationInput = req.body;
    const invitation = await service(req).create(data, {
      orgId: req.membership.orgId,
      invitedByMembershipId: req.membership.membershipId,
      // The invite is bound to the owner's face, so acceptance joins that face.
      portalType: req.membership.portalType,
    });
    res.status(201).json(invitation);
  },

  list: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(await service(req).list(req.membership.orgId, req.membership.portalType));
  },

  revoke: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const invitation = await service(req).revoke(
      req.membership.orgId,
      req.params.id,
      req.membership.portalType,
    );
    res.json(invitation);
  },

  // --- Public / token ---------------------------------------------------------
  preview: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).preview(req.params.token));
  },

  // Existing user: authenticate ran, so req.auth is set. The face they join comes from the
  // invitation's own portal_type, so the tree the accept arrives on doesn't matter.
  accept: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth) throw createError(401, 'Not authenticated');
    const result = await service(req).acceptExisting(req.params.token, {
      userId: req.auth.userId,
      email: req.auth.email,
    });
    res.json(result);
  },

  signup: async (req: Request, res: Response): Promise<void> => {
    const data: InvitationSignupInput = req.body;
    res.status(201).json(await service(req).signup(req.params.token, data));
  },

  confirm: async (req: Request, res: Response): Promise<void> => {
    const data: InvitationConfirmInput = req.body;
    res.json(await service(req).confirm(req.params.token, data));
  },
};
