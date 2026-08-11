import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validateBody } from '../../middleware/validateBody.js';
import { authController } from './auth.controller.js';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  refreshSchema,
  resendCodeSchema,
  resetPasswordSchema,
} from './auth.schema.js';

/**
 * Auth routes for the **platform (admin) portal**, mounted at
 * /api/v1/platform/auth. Same controller and schemas as `authRoutes`, minus the
 * two routes that would create an account: `signup` and `confirm`.
 *
 * That omission is the reason this file exists. `signup` takes its portal from
 * `portalOf(req)`, so mounting it on this tree would let anyone who can reach the
 * prefix mint a membership with `portal_type = 'platform'` — the admin face,
 * self-served. Platform memberships are provisioned out-of-band instead, which is
 * what keeps the portal a meaningful signal rather than something a stranger can
 * claim for themselves.
 *
 * Note the shape: denial is a route that isn't mounted, so it's a 404 from the
 * route table rather than a conditional inside a shared handler. Same mechanism
 * that keeps the org-scoped features off this tree (docs/14 D6).
 *
 *   POST /resend-code      { email }                     -> 204  (resend signup code)
 *   POST /forgot-password  { email }                     -> 204  (email a reset code)
 *   POST /reset-password   { email, code, newPassword }  -> 204  (set new password)
 *   POST /login            { email, password }           -> 200 AuthTokens
 *   POST /refresh          { refreshToken, email }       -> 200 AuthTokens
 *   POST /logout           (Bearer access token)         -> 204  (global sign-out)
 *   POST /change-password  { currentPassword, newPassword } (Bearer) -> 204
 */
export const authAdminRoutes = Router();

authAdminRoutes.post(
  '/resend-code',
  validateBody(resendCodeSchema),
  authController.resendCode,
);
authAdminRoutes.post(
  '/forgot-password',
  validateBody(forgotPasswordSchema),
  authController.forgotPassword,
);
authAdminRoutes.post(
  '/reset-password',
  validateBody(resetPasswordSchema),
  authController.resetPassword,
);
authAdminRoutes.post('/login', validateBody(loginSchema), authController.login);
authAdminRoutes.post('/refresh', validateBody(refreshSchema), authController.refresh);
authAdminRoutes.post('/logout', authController.logout);
authAdminRoutes.post(
  '/change-password',
  authenticate,
  validateBody(changePasswordSchema),
  authController.changePassword,
);
