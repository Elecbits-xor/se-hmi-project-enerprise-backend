import { z } from '../../shared/zod.js';
import { PORTAL_TYPES, SIGN_IN_PORTALS } from '../../shared/constants/constants.js';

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

// Pre-login: the sign-in page asks which front doors this email can walk through,
// before there is any session to ask `/me` with. Email only — a password here would
// make it a login route, and the answer is the same either way.
export const emailLookupSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
});

// The email identifies whose refresh token this is: a refresh token is opaque, but
// the SECRET_HASH needs the caller's Cognito sub, which we resolve from the email.
export const refreshSchema = z.object({
  refreshToken: z.string().min(1),
  email: z.string().trim().toLowerCase().email(),
});

// Logout revokes this one refresh token, so only the session that holds it ends.
// No access token needed: a session whose access token has expired can still
// sign out.
export const logoutSchema = z.object({
  refreshToken: z.string().min(1),
});

export type SignupInput = z.infer<typeof signupSchema>;
export type ConfirmInput = z.infer<typeof confirmSchema>;
export type ResendCodeInput = z.infer<typeof resendCodeSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;
export type LogoutInput = z.infer<typeof logoutSchema>;
export type EmailLookupInput = z.infer<typeof emailLookupSchema>;

// --- Response schemas -------------------------------------------------------
export const signupResultSchema = z
  .object({
    userId: z.string().uuid(),
    email: z.string().email(),
    orgId: z.string().uuid(),
    portalType: z.enum(PORTAL_TYPES),
    role: z.string(),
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

// When the account has TOTP MFA on, login returns this instead of tokens: the
// password was accepted but a one-time code is still needed. The client finishes
// the sign-in by POSTing `session` + `email` + the code to `/mfa/challenge`.
// `mfaRequired: true` is the discriminant a client checks to tell the two apart.
export const mfaChallengeRequiredSchema = z
  .object({
    mfaRequired: z.literal(true),
    session: z.string(),
    email: z.string().email(),
  })
  .openapi('MfaChallengeRequired');

// Login yields tokens outright, or the MFA challenge to complete first.
export const loginResultSchema = z
  .union([authTokensSchema, mfaChallengeRequiredSchema])
  .openapi('LoginResult');

// One face this email holds on an org. `role` is the membership's label, so
// 'owner' marks the org the email owns on that portal and anything else an org it
// was added to.
export const emailLookupPortalSchema = z
  .object({
    portalType: z.enum(PORTAL_TYPES),
    role: z.string(),
  })
  .openapi('EmailLookupPortal');

// An org the email belongs to, with every portal it holds a membership on there.
export const emailLookupOrgSchema = z
  .object({
    orgId: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
    // The org's admin-portal switch, as stored. Not a promise the email can use it: admin
    // also needs both a customer and a vendor membership here, which `portals` shows.
    adminPortalEnabled: z.boolean(),
    portals: z.array(emailLookupPortalSchema),
  })
  .openapi('EmailLookupOrg');

// `portalTypes` is the set of front doors this email may sign in through — at most
// one entry per portal however many orgs are behind it — and stays for clients that
// only pick a door. `organizations` breaks that down per org, so a sign-in page can
// also offer the org before there is a session.
//
// SIGN_IN_PORTALS rather than PORTAL_TYPES: `admin` is a door without being a membership face,
// so it appears here for an org that has the portal switched on, and nowhere a face is wanted.
export const emailLookupResultSchema = z
  .object({
    email: z.string().email(),
    portalTypes: z.array(z.enum(SIGN_IN_PORTALS)),
    organizations: z.array(emailLookupOrgSchema),
  })
  .openapi('EmailLookupResult');
