import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validateBody } from '../../middleware/validateBody.js';
import { mfaController } from './mfa.controller.js';
import { mfaChallengeSchema, mfaVerifySchema } from './mfa.schema.js';

/**
 * TOTP (authenticator-app) MFA routes, mounted at `/api/v1/mfa` on the neutral tree.
 *
 *   POST /setup      -> 200 MfaSetup   (authenticated; associate a secret)
 *   POST /verify     -> 200 MfaStatus  (authenticated; confirm a code + enable)
 *   POST /disable    -> 200 MfaStatus  (authenticated; turn MFA off)
 *   POST /challenge  -> 200 AuthTokens (public; finish a login stalled on MFA)
 *
 * Portal-neutral on purpose: MFA is self-scoped — every route acts on the caller's
 * OWN Cognito identity (via their access token) and none reads `portalOf`, so a
 * user can only ever touch their own two-factor settings. That makes "any portal
 * can reach it" correct, not a risk: customer, vendor, and platform users all
 * secure their own account through the same routes. `/challenge` takes no token —
 * the login `session` is the credential — so `authenticate` guards only the
 * management routes.
 */
export const mfaRoutes = Router();

mfaRoutes.post('/setup', authenticate, mfaController.setup);
mfaRoutes.post(
  '/verify',
  authenticate,
  validateBody(mfaVerifySchema),
  mfaController.verify,
);
mfaRoutes.post('/disable', authenticate, mfaController.disable);
mfaRoutes.post('/challenge', validateBody(mfaChallengeSchema), mfaController.challenge);
