import type { z } from 'zod';
import type { authTokensSchema, signupResultSchema } from './auth.schema.js';

/**
 * Auth response types — inferred from the Zod response schemas so the types, the
 * runtime shapes, and the OpenAPI docs all come from one definition.
 *
 *  - `AuthTokens`   : tokens Cognito returns on login.
 *  - `SignupResult` : the linked user + the org created for them (they're owner)
 *    and whether Cognito still needs email confirmation.
 */
export type AuthTokens = z.infer<typeof authTokensSchema>;
export type SignupResult = z.infer<typeof signupResultSchema>;
