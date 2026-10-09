import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { requireBootstrapSecret } from '../../middleware/bootstrapSecret.js';
import { validateBody } from '../../middleware/validateBody.js';
import { authController } from './auth.controller.js';
import {
  changePasswordSchema,
  confirmSchema,
  forgotPasswordSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
  resendCodeSchema,
  resetPasswordSchema,
  signupSchema,
} from './auth.schema.js';

/**
 * Auth routes for the **platform portal**, mounted at /api/v1/platform/auth. Same
 * controller and schemas as `authRoutes`, minus the two routes that would create
 * an account: `signup` and `confirm`.
 *
 * That omission is the reason this file exists. `signup` takes its portal from
 * `portalOf(req)`, so mounting it on this tree would let anyone who can reach the
 * prefix mint a membership with `portal_type = 'platform'` — the staff face,
 * self-served. Platform memberships are provisioned out-of-band instead, which is
 * what keeps the portal a meaningful signal rather than something a stranger can
 * claim for themselves.
 *
 * Note the shape: denial is a route that isn't mounted, so it's a 404 from the
 * route table rather than a conditional inside a shared handler. Same mechanism
 * that keeps the org-scoped features off this tree (docs/14 D6).
 *
 * The one exception to "no self-serve platform account" is `bootstrap-signup`: the same
 * `signup` handler, but gated by the **bootstrap secret** (`X-Bootstrap-Token`) instead of the
 * open tree, and deliberately absent from the API docs. It reuses the normal flow — because it
 * runs on this tree, `portalOf(req)` is 'platform', so it provisions a platform-owner account;
 * the emailed confirmation code is redeemed via `/confirm` below. `confirm` is safe to expose
 * (it creates no membership — just marks the Cognito account confirmed), unlike `signup`. This
 * is the provisioning door for the FIRST platform user; keep it secret-only.
 *
 *   POST /bootstrap-signup { email, password, fullName, orgName } (X-Bootstrap-Token) -> 201
 *   POST /confirm          { email, code }               -> 204  (confirm the bootstrap signup)
 *   POST /resend-code      { email }                     -> 204  (resend signup code)
 *   POST /forgot-password  { email }                     -> 204  (email a reset code)
 *   POST /reset-password   { email, code, newPassword }  -> 204  (set new password)
 *   POST /login            { email, password }           -> 200 AuthTokens
 *   POST /refresh          { refreshToken, email }       -> 200 AuthTokens
 *   POST /logout           { refreshToken }              -> 204  (this session only)
 *   POST /change-password  { currentPassword, newPassword } (Bearer) -> 204
 */
export const authPlatformRoutes = Router();

// Out-of-band platform provisioning — NOT public (secret-gated, undocumented). Same signup
// handler; the platform portal is supplied by this tree, not the body.
authPlatformRoutes.post(
  '/bootstrap-signup',
  requireBootstrapSecret,
  validateBody(signupSchema),
  authController.signup,
);

// Confirm a bootstrap signup with the emailed code. Portal-agnostic and membership-free, so —
// unlike signup — it's safe to expose here; it just marks the Cognito account confirmed.
authPlatformRoutes.post('/confirm', validateBody(confirmSchema), authController.confirm);

authPlatformRoutes.post(
  '/resend-code',
  validateBody(resendCodeSchema),
  authController.resendCode,
);
authPlatformRoutes.post(
  '/forgot-password',
  validateBody(forgotPasswordSchema),
  authController.forgotPassword,
);
authPlatformRoutes.post(
  '/reset-password',
  validateBody(resetPasswordSchema),
  authController.resetPassword,
);
authPlatformRoutes.post('/login', validateBody(loginSchema), authController.login);
authPlatformRoutes.post('/refresh', validateBody(refreshSchema), authController.refresh);
authPlatformRoutes.post('/logout', validateBody(logoutSchema), authController.logout);
authPlatformRoutes.post(
  '/change-password',
  authenticate,
  validateBody(changePasswordSchema),
  authController.changePassword,
);
