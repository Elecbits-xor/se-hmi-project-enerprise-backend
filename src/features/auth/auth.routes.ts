import { Router } from 'express';
import { validateBody } from '../../middleware/validateBody.js';
import { authController } from './auth.controller.js';
import { confirmSchema, loginSchema, signupSchema } from './auth.schema.js';

/**
 * Auth routes (mounted at /api/v1/auth). All public — these are how a user
 * obtains a session in the first place. Each route validates its body first.
 *
 *   POST /signup   { email, password, fullName, orgName }  -> 201 SignupResult
 *   POST /confirm  { email, code }                -> 204
 *   POST /login    { email, password }            -> 200 AuthTokens
 *   POST /logout   (Bearer access token)          -> 204  (global sign-out)
 */
export const authRoutes = Router();

authRoutes.post('/signup', validateBody(signupSchema), authController.signup);
authRoutes.post('/confirm', validateBody(confirmSchema), authController.confirm);
authRoutes.post('/login', validateBody(loginSchema), authController.login);
authRoutes.post('/logout', authController.logout);
