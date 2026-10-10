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
 * Auth routes for the **admin portal**, mounted at /api/v1/admin/auth. Same controller and
 * schemas as `authRoutes`, minus everything that could create an account: `signup`, `confirm`,
 * and the platform tree's secret-gated `bootstrap-signup`.
 *
 * That omission is the reason this file exists rather than reusing `authRoutes`. `signup` takes
 * its portal from `portalOf(req)`, so mounting it on this tree would let anyone who can reach
 * the prefix mint a membership with `portal_type = 'admin'` — a face that says its holder
 * ADMINISTERS an org. Self-served, that is the whole model undone.
 *
 * Unlike platform there is no bootstrap door either, and there does not need to be: the first
 * platform account has to come from somewhere, but an admin membership is always granted BY an
 * org that already exists, to someone who already has an identity. Provisioning lands with the
 * org-scoped tree; until then every login here correctly answers 403, because nobody holds the
 * face yet.
 *
 * Note the shape: denial is a route that isn't mounted, so it's a 404 from the route table
 * rather than a conditional inside a shared handler — the same mechanism that keeps `signup`
 * off the platform tree.
 *
 * Login needs no admin-specific code. `auth.service.login` already refuses an email with no
 * face on the bound portal, so with `admin` a real portal that check reads "this account
 * administers nothing" and 403s.
 *
 *   POST /resend-code      { email }                     -> 204  (resend a signup code)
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

authAdminRoutes.post('/login', validateBody(loginSchema), authController.adminLogin);
authAdminRoutes.post('/refresh', validateBody(refreshSchema), authController.refresh);
authAdminRoutes.post('/logout', authenticate, authController.logout);
authAdminRoutes.post(
  '/change-password',
  authenticate,
  validateBody(changePasswordSchema),
  authController.changePassword,
);
