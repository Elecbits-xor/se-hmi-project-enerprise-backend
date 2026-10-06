import type { z } from 'zod';
import type {
  authTokensSchema,
  emailLookupOrgSchema,
  emailLookupResultSchema,
  loginResultSchema,
  mfaChallengeRequiredSchema,
  signupResultSchema,
} from './auth.schema.js';

/**
 * Auth response types — inferred from the Zod response schemas so the types, the
 * runtime shapes, and the OpenAPI docs all come from one definition.
 *
 *  - `AuthTokens`   : tokens Cognito returns on login.
 *  - `MfaChallengeRequired` : returned by login instead of tokens when the account
 *    has TOTP MFA on — the handle to finish the sign-in with a code.
 *  - `LoginResult`  : the union login actually returns (tokens or the challenge).
 *  - `SignupResult` : the linked user + the org created for them (they're owner)
 *    and whether Cognito still needs email confirmation.
 *  - `EmailLookupResult` : the portals an email can sign in through, pre-login,
 *    plus the orgs behind them (`EmailLookupOrg`, one per org).
 */
export type AuthTokens = z.infer<typeof authTokensSchema>;
export type MfaChallengeRequired = z.infer<typeof mfaChallengeRequiredSchema>;
export type LoginResult = z.infer<typeof loginResultSchema>;
export type SignupResult = z.infer<typeof signupResultSchema>;
export type EmailLookupResult = z.infer<typeof emailLookupResultSchema>;
export type EmailLookupOrg = z.infer<typeof emailLookupOrgSchema>;
