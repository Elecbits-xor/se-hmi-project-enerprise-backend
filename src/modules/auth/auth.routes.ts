import { Router } from 'express';
import { authController } from './auth.controller.js';

/**
 * Auth routes (mounted at /api/v1/auth). All public — these are how a user
 * obtains a session in the first place.
 *
 *   POST /signup   { email, password, fullName? }  -> 201 SignupResult
 *   POST /confirm  { email, code }                 -> 204
 *   POST /login    { email, password }             -> 200 AuthTokens
 */
export const authRoutes = Router();

authRoutes.post('/signup', authController.signup);
authRoutes.post('/confirm', authController.confirm);
authRoutes.post('/login', authController.login);
