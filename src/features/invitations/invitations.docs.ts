import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  createInvitationSchema,
  invitationAcceptResultSchema,
  invitationConfirmSchema,
  invitationPreviewSchema,
  invitationSchema,
  invitationSignupResultSchema,
  invitationSignupSchema,
} from './invitations.schema.js';

const orgIdParam = z.object({ orgId: z.string().uuid() });
const tokenParam = z.object({ token: z.string() });

/** OpenAPI registration for the invitations routes. */
export const registerInvitationsDocs = (registry: OpenAPIRegistry): void => {
  // --- Owner, org-scoped ----------------------------------------------------
  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/invitations',
    tags: ['Invitations'],
    summary: 'Invite a member (owner only)',
    security: [{ bearerAuth: [] }],
    request: { params: orgIdParam, body: jsonBody(createInvitationSchema) },
    responses: {
      201: jsonResponse('Invitation created and emailed', invitationSchema),
      400: errorResponse('Validation error'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not the org owner'),
      409: errorResponse('Already a member of the organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/invitations',
    tags: ['Invitations'],
    summary: 'List invitations for the org (owner only)',
    security: [{ bearerAuth: [] }],
    request: { params: orgIdParam },
    responses: {
      200: jsonResponse('Invitations', z.array(invitationSchema)),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not the org owner'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/invitations/{id}/revoke',
    tags: ['Invitations'],
    summary: 'Revoke a pending invitation (owner only)',
    security: [{ bearerAuth: [] }],
    request: { params: orgIdParam.extend({ id: z.string().uuid() }) },
    responses: {
      200: jsonResponse('Revoked', invitationSchema),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not the org owner'),
      404: errorResponse('Pending invitation not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // --- Public / token -------------------------------------------------------
  registry.registerPath({
    method: 'get',
    path: '/customer/invitations/{token}',
    tags: ['Invitations'],
    summary: 'Preview an invitation (public)',
    request: { params: tokenParam },
    responses: {
      200: jsonResponse('Invitation preview', invitationPreviewSchema),
      404: errorResponse('Invitation not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/invitations/{token}/accept',
    tags: ['Invitations'],
    summary: 'Accept as an existing, logged-in user',
    security: [{ bearerAuth: [] }],
    request: { params: tokenParam },
    responses: {
      200: jsonResponse('Joined', invitationAcceptResultSchema),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Invitation was sent to a different email'),
      404: errorResponse('Invitation not found'),
      410: errorResponse('Invitation expired, revoked, or already accepted'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/invitations/{token}/signup',
    tags: ['Invitations'],
    summary: 'Sign up as a new invited user (sends a verification code)',
    request: { params: tokenParam, body: jsonBody(invitationSignupSchema) },
    responses: {
      201: jsonResponse('Verification code sent', invitationSignupResultSchema),
      400: errorResponse('Validation error, or password rejected'),
      404: errorResponse('Invitation not found'),
      409: errorResponse('Account already exists — log in and accept instead'),
      410: errorResponse('Invitation expired, revoked, or already accepted'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/invitations/{token}/confirm',
    tags: ['Invitations'],
    summary: 'Confirm the code, create the account, and join the org',
    request: { params: tokenParam, body: jsonBody(invitationConfirmSchema) },
    responses: {
      200: jsonResponse('Joined', invitationAcceptResultSchema),
      400: errorResponse('Validation error, or invalid/expired code'),
      404: errorResponse('Invitation not found'),
      410: errorResponse('Invitation expired, revoked, or already accepted'),
      default: errorResponse('Unexpected error'),
    },
  });
};
