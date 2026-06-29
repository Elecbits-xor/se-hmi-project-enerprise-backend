import type { Role } from '../../shared/constants/constants.js';

/**
 * Auth module types.
 *
 * Scope today: email/password signup (which also creates the signer's
 * organization and an owner membership), email confirmation, and login — all via
 * AWS Cognito (backend-proxy). Cognito issues the tokens; our DB owns the user,
 * organization, and membership.
 */

/** Tokens returned by Cognito on a successful login. */
export interface AuthTokens {
  accessToken: string;
  idToken: string;
  refreshToken?: string;
  /** Access-token lifetime in seconds. */
  expiresIn: number;
  tokenType: string;
}

/**
 * Result of a signup: the linked user, the organization created for them, their
 * role in it (always `owner` for the org's first member), and whether Cognito
 * still needs email confirmation.
 */
export interface SignupResult {
  userId: string; // our users.id
  cognitoSub: string; // Cognito subject
  email: string;
  orgId: string; // the organization created at signup
  role: Role; // the signer is the org owner
  /** false when Cognito requires email confirmation before login. */
  confirmed: boolean;
}
