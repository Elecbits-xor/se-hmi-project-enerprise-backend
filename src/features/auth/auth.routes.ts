import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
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
 * Auth routes (mounted at /api/v1/<portal>/auth). All public — these are how a user
 * obtains a session in the first place. Each route validates its body first.
 *
 * Portal-agnostic in behaviour: one human, one identity, one login whichever portals
 * they hold. `signup` is the exception — it creates a membership, and it takes the
 * portal from `portalOf(req)`, so which face the new org gets is decided by the tree
 * this router is mounted on, not by the client. The customer and vendor trees both
 * mount this one object, so `/customer/auth/login` and `/vendor/auth/login` are
 * separate endpoints over shared code (docs/14 D1a).
 *
 * The platform tree mounts `authPlatformRoutes` instead — this set without
 * `signup` and `confirm`, because the staff face must not be self-servable.
 *
 *   POST /signup           { email, password, fullName, orgName } -> 201 SignupResult
 *   POST /confirm          { email, code }               -> 204
 *   POST /resend-code      { email }                     -> 204  (resend signup code)
 *   POST /forgot-password  { email }                     -> 204  (email a reset code)
 *   POST /reset-password   { email, code, newPassword }  -> 204  (set new password)
 *   POST /login            { email, password }           -> 200 AuthTokens
 *   POST /refresh          { refreshToken, email }        -> 200 AuthTokens
 *   POST /logout           { refreshToken }              -> 204  (this session only)
 *   POST /change-password  { currentPassword, newPassword } (Bearer) -> 204
 */
export const authRoutes = Router();

authRoutes.post('/signup', validateBody(signupSchema), authController.signup);
authRoutes.post('/confirm', validateBody(confirmSchema), authController.confirm);
authRoutes.post(
  '/resend-code',
  validateBody(resendCodeSchema),
  authController.resendCode,
);
authRoutes.post(
  '/forgot-password',
  validateBody(forgotPasswordSchema),
  authController.forgotPassword,
);
authRoutes.post(
  '/reset-password',
  validateBody(resetPasswordSchema),
  authController.resetPassword,
);
authRoutes.post('/login', validateBody(loginSchema), authController.login);
authRoutes.post('/refresh', validateBody(refreshSchema), authController.refresh);
authRoutes.post('/logout', validateBody(logoutSchema), authController.logout);
authRoutes.post(
  '/change-password',
  authenticate,
  validateBody(changePasswordSchema),
  authController.changePassword,
);
