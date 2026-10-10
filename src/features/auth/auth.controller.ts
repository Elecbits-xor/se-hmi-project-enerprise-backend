import type { Request, Response } from 'express';
import { portalOf } from '../../middleware/portal.js';
import { bearerToken } from '../../shared/helpers/helpers.js';
import { createAuthRepository } from './auth.repository.js';
import type {
  ChangePasswordInput,
  ConfirmInput,
  EmailLookupInput,
  ForgotPasswordInput,
  LoginInput,
  LogoutInput,
  RefreshInput,
  ResendCodeInput,
  ResetPasswordInput,
  SignupInput,
} from './auth.schema.js';
import { createAuthService } from './auth.service.js';

/**
 * HTTP layer for auth. The body is already validated by `validateBody(...)` on
 * each route, so `req.body` is the parsed payload — we annotate it with the
 * schema's input type. Delegate to the service, shape the response. No business
 * logic here. `express-async-errors` routes any thrown error to the central
 * errorHandler, so no try/catch is needed.
 */

// Composition root: build the auth service with a request-scoped repository.
const service = (req: Request) =>
  createAuthService({ repo: createAuthRepository(req.db) });

export const authController = {
  // The tree this arrived on decides which face the new org gets — the body says
  // nothing about it.
  signup: async (req: Request, res: Response): Promise<void> => {
    const data: SignupInput = req.body;
    const result = await service(req).signup(data, portalOf(req));
    res.status(201).json(result);
  },

  confirm: async (req: Request, res: Response): Promise<void> => {
    const data: ConfirmInput = req.body;
    await service(req).confirm(data);
    res.status(204).end();
  },

  resendCode: async (req: Request, res: Response): Promise<void> => {
    const data: ResendCodeInput = req.body;
    await service(req).resendCode(data);
    res.status(204).end();
  },

  forgotPassword: async (req: Request, res: Response): Promise<void> => {
    const data: ForgotPasswordInput = req.body;
    await service(req).forgotPassword(data);
    res.status(204).end();
  },

  resetPassword: async (req: Request, res: Response): Promise<void> => {
    const data: ResetPasswordInput = req.body;
    await service(req).resetPassword(data);
    res.status(204).end();
  },

  login: async (req: Request, res: Response): Promise<void> => {
    const data: LoginInput = req.body;
    // The tree this arrived on is the portal the caller must hold a face on to sign in here.
    const tokens = await service(req).login(data, portalOf(req));
    res.json(tokens);
  },

  // Served from the portal-neutral tree (`/api/v1/auth`), so — unlike every other
  /**
   * `/admin/auth/login`. No `portalOf(req)`: the admin tree binds no portal, because admin is a
   * door rather than a membership face. The service gates on the org's flag instead.
   */
  adminLogin: async (req: Request, res: Response): Promise<void> => {
    const data: LoginInput = req.body;
    const tokens = await service(req).loginAdmin(data);
    res.json(tokens);
  },

  // handler here — there is no `portalOf(req)` to read: the portal is this route's
  // output, not its input.
  emailLookup: async (req: Request, res: Response): Promise<void> => {
    const data: EmailLookupInput = req.body;
    const result = await service(req).lookupEmail(data);
    res.json(result);
  },

  refresh: async (req: Request, res: Response): Promise<void> => {
    const data: RefreshInput = req.body;
    const tokens = await service(req).refresh(data);
    res.json(tokens);
  },

  logout: async (req: Request, res: Response): Promise<void> => {
    const data: LogoutInput = req.body;
    await service(req).logout(data);
    res.status(204).end();
  },

  changePassword: async (req: Request, res: Response): Promise<void> => {
    // Cognito changes the password against the raw access token (verified by the
    // `authenticate` middleware on this route).
    const data: ChangePasswordInput = req.body;
    await service(req).changePassword(bearerToken(req), data);
    res.status(204).end();
  },
};
