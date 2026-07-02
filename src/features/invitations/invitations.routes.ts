import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership, requireRole } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { invitationsController } from './invitations.controller.js';
import {
  createInvitationSchema,
  invitationConfirmSchema,
  invitationSignupSchema,
} from './invitations.schema.js';

/**
 * Owner-only, org-scoped routes (mounted at /orgs/:orgId/invitations). The whole
 * router requires a valid token, membership in the org, and the owner role.
 *
 *   POST /            { email, role }   -> 201 Invitation   (create + email link)
 *   GET  /                              -> 200 Invitation[] (list for the org)
 *   POST /:id/revoke                    -> 200 Invitation   (revoke a pending one)
 */
export const invitationOwnerRoutes = Router({ mergeParams: true });
invitationOwnerRoutes.use(authenticate, loadMembership, requireRole('owner'));
invitationOwnerRoutes.post(
  '/',
  validateBody(createInvitationSchema),
  invitationsController.create,
);
invitationOwnerRoutes.get('/', invitationsController.list);
invitationOwnerRoutes.post('/:id/revoke', invitationsController.revoke);

/**
 * Public, token-based routes (mounted at /invitations). The token is the secret;
 * it identifies the invitation, org, email, and role.
 *
 *   GET  /:token           -> 200 InvitationPreview  (details; login vs signup)
 *   POST /:token/accept     -> 200 accept  (EXISTING user; requires bearer token)
 *   POST /:token/signup     -> 201 code sent (NEW user: { password, fullName? })
 *   POST /:token/confirm    -> 200 accept  (NEW user: { code } — verifies + joins)
 */
export const invitationPublicRoutes = Router();
invitationPublicRoutes.get('/:token', invitationsController.preview);
invitationPublicRoutes.post('/:token/accept', authenticate, invitationsController.accept);
invitationPublicRoutes.post(
  '/:token/signup',
  validateBody(invitationSignupSchema),
  invitationsController.signup,
);
invitationPublicRoutes.post(
  '/:token/confirm',
  validateBody(invitationConfirmSchema),
  invitationsController.confirm,
);
