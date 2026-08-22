import { z } from '../../shared/zod.js';

/**
 * Request and response schemas for the TOTP (authenticator-app) MFA routes. The
 * request schemas back `validateBody`; the response ones are the single source for
 * the OpenAPI docs and the inferred types (mfa.types.ts). Cognito is the system of
 * record for MFA state — nothing here is persisted in our DB.
 */

// A TOTP code is the authenticator's 6 digits; kept as a bounded string (not a
// number) so a leading zero survives. `challenge` reuses the same shape.
const totpCode = z
  .string()
  .trim()
  .regex(/^\d{6,8}$/, 'Enter the 6-digit code');

// Enrolment step two: prove the just-associated secret was scanned correctly.
export const mfaVerifySchema = z.object({ code: totpCode }).strict();

// Login step two (pre-token, public): finish a login stalled on the MFA challenge.
// `session` is the opaque handle the login response returned; `email` identifies
// whose challenge it is (for the SECRET_HASH), matching the refresh route's model.
export const mfaChallengeSchema = z
  .object({
    email: z.string().trim().toLowerCase().email(),
    session: z.string().min(1),
    code: totpCode,
  })
  .strict();

export type MfaVerifyInput = z.infer<typeof mfaVerifySchema>;
export type MfaChallengeInput = z.infer<typeof mfaChallengeSchema>;

// --- Response schemas -------------------------------------------------------

// Enrolment step one: the shared secret to render as a QR (`otpauthUri`) or show
// for manual entry (`secretCode`). Not yet active — verify a code to enable.
export const mfaSetupSchema = z
  .object({
    secretCode: z.string(),
    otpauthUri: z.string(),
  })
  .openapi('MfaSetup');

// The on/off outcome after enabling/disabling, so the client needn't re-fetch /me.
export const mfaStatusSchema = z.object({ mfaEnabled: z.boolean() }).openapi('MfaStatus');
