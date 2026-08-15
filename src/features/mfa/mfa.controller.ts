import type { Request, Response } from 'express';
import createError from 'http-errors';
import { bearerToken } from '../../shared/helpers/helpers.js';
import type { MfaChallengeInput, MfaVerifyInput } from './mfa.schema.js';
import { createMfaService } from './mfa.service.js';

/**
 * HTTP layer for the TOTP MFA routes. The management routes (setup/verify/disable)
 * run behind `authenticate`, so `req.auth` and the bearer token are present. The
 * challenge route is public — it's how a login that stalled on MFA is finished,
 * before any token exists.
 */
const service = () => createMfaService();

export const mfaController = {
  setup: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth) throw createError(401, 'Not authenticated');
    // The email labels the entry in the user's authenticator app.
    const result = await service().setup(bearerToken(req), req.auth.email);
    res.json(result);
  },

  verify: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth) throw createError(401, 'Not authenticated');
    const data: MfaVerifyInput = req.body;
    const result = await service().verify(bearerToken(req), data);
    // Security-notable and the only trace we keep — MFA state lives in Cognito, so
    // there's no audit_log row. Never log the secret or the code.
    req.log.info({ userId: req.auth.userId }, 'mfa enabled');
    res.json(result);
  },

  disable: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth) throw createError(401, 'Not authenticated');
    const result = await service().disable(bearerToken(req));
    req.log.info({ userId: req.auth.userId }, 'mfa disabled');
    res.json(result);
  },

  // Public: completes a login stalled on the MFA challenge, so no `req.auth` here —
  // the session handle from the login response is the credential.
  challenge: async (req: Request, res: Response): Promise<void> => {
    const data: MfaChallengeInput = req.body;
    const tokens = await service().completeChallenge(data);
    res.json(tokens);
  },
};
