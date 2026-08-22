import {
  INVITABLE_ROLES,
  INVITATION_STATUSES,
  PORTAL_TYPES,
  ROLES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Request + response schemas for the invitations routes (Zod). Requests are
 * validated with these; responses are the source for the OpenAPI docs and the TS
 * types (see invitations.types.ts).
 */

// --- Requests ---------------------------------------------------------------
export const createInvitationSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  role: z.enum(INVITABLE_ROLES), // member | admin — never owner
});
export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;

export const invitationSignupSchema = z.object({
  password: z.string().min(8).max(256),
  // Optional — Cognito needs a name, so we fall back to the email local part.
  fullName: z.string().trim().min(1).max(200).optional(),
});
export type InvitationSignupInput = z.infer<typeof invitationSignupSchema>;

export const invitationConfirmSchema = z.object({
  code: z.string().trim().min(1).max(64),
});
export type InvitationConfirmInput = z.infer<typeof invitationConfirmSchema>;

// --- Responses --------------------------------------------------------------
export const invitationSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    email: z.string().email(),
    role: z.enum(ROLES),
    portalType: z.enum(PORTAL_TYPES), // the face this invite joins
    status: z.enum(INVITATION_STATUSES),
    expiresAt: z.string().datetime(),
    acceptedAt: z.string().datetime().nullable(),
    createdAt: z.string().datetime(),
  })
  .openapi('Invitation');

export const invitationPreviewSchema = z
  .object({
    orgId: z.string().uuid(),
    orgName: z.string(),
    email: z.string().email(),
    role: z.enum(ROLES),
    // The face this invite joins — the client routes the accept to this portal's tree.
    portalType: z.enum(PORTAL_TYPES),
    status: z.enum(INVITATION_STATUSES),
    expiresAt: z.string().datetime(),
    expired: z.boolean(),
    usable: z.boolean(), // pending AND not expired
    userExists: z.boolean(), // client shows login vs signup
  })
  .openapi('InvitationPreview');

export const invitationAcceptResultSchema = z
  .object({
    orgId: z.string().uuid(),
    role: z.enum(ROLES),
    joined: z.boolean(),
  })
  .openapi('InvitationAcceptResult');

export const invitationSignupResultSchema = z
  .object({
    email: z.string().email(),
    codeSent: z.boolean(),
  })
  .openapi('InvitationSignupResult');
