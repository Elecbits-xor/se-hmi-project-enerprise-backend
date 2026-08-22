import type { z } from 'zod';
import type { mfaSetupSchema, mfaStatusSchema } from './mfa.schema.js';

/**
 * MFA response types — inferred from the Zod response schemas so the types, the
 * runtime shapes, and the OpenAPI docs stay one definition. The login-challenge
 * completion returns `AuthTokens` (auth.types.ts), reused rather than redefined.
 */
export type MfaSetup = z.infer<typeof mfaSetupSchema>;
export type MfaStatus = z.infer<typeof mfaStatusSchema>;
