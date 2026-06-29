/**
 * Auth module types.
 *
 * Scope today: email/password signup, email confirmation, and login — all via
 * AWS Cognito (backend-proxy). Cognito issues the tokens; our `users` row mirrors
 * the identity. Org/membership provisioning is a later phase.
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

/** Result of a signup: the linked user plus whether Cognito needs confirmation. */
export interface SignupResult {
  userId: string; // our users.id
  cognitoSub: string; // Cognito subject
  email: string;
  /** false when Cognito requires email confirmation before login. */
  confirmed: boolean;
}
