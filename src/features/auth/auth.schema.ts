import { z } from '../../shared/zod.js';
import { PORTAL_TYPES, ROLES } from '../../shared/constants/constants.js';

/**
 * Request and response schemas for the auth routes (Zod). Requests are validated
 * with these; responses double as the source for the OpenAPI docs and the TS
 * types (see auth.types.ts). Keep separate from the DB tables in src/db/schema.
 */

export const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  // Cognito enforces the real policy; this is a cheap first gate.
  password: z.string().min(8).max(256),
  // Required: the pool mandates given_name, which we derive from this.
  fullName: z.string().trim().min(1).max(200),
  // The signer's organization name. A new org is created and they become its owner.
  orgName: z.string().trim().min(1).max(200),
  // No portalType: the front door is the tree this request arrived on, read with
  // portalOf(req) like every other portal-aware handler. A client has no field to
  // ask for a portal with, so the mount list decides — and that is what keeps
  // 'platform' out of reach, since the platform tree mounts no signup route.
});

export const confirmSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  code: z.string().trim().min(1).max(64),
});

export const resendCodeSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
});

export const resetPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  code: z.string().trim().min(1).max(64),
  // Cognito enforces the real policy; this is a cheap first gate (as in signup).
  newPassword: z.string().min(8).max(256),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(8).max(256),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(256),
});

// The email identifies whose refresh token this is: a refresh token is opaque, but
// the SECRET_HASH needs the caller's Cognito sub, which we resolve from the email.
export const refreshSchema = z.object({
  refreshToken: z.string().min(1),
  email: z.string().trim().toLowerCase().email(),
});

export type SignupInput = z.infer<typeof signupSchema>;
export type ConfirmInput = z.infer<typeof confirmSchema>;
export type ResendCodeInput = z.infer<typeof resendCodeSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;

// --- Response schemas -------------------------------------------------------
export const signupResultSchema = z
  .object({
    userId: z.string().uuid(),
    cognitoSub: z.string(),
    email: z.string().email(),
    orgId: z.string().uuid(),
    portalType: z.enum(PORTAL_TYPES),
    role: z.enum(ROLES),
    confirmed: z.boolean(),
  })
  .openapi('SignupResult');

export const authTokensSchema = z
  .object({
    accessToken: z.string(),
    idToken: z.string(),
    refreshToken: z.string().optional(),
    expiresIn: z.number().int(),
    tokenType: z.string(),
  })
  .openapi('AuthTokens');
