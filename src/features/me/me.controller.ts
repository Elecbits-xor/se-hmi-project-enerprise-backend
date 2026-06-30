import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createMeRepository } from './me.repository.js';
import { createMeService } from './me.service.js';

/**
 * HTTP layer for `/me`. `authenticate` has already run, so `req.auth` is set;
 * we just return the caller's profile + memberships.
 */
const service = (req: Request) => createMeService({ repo: createMeRepository(req.db) });

export const meController = {
  getMe: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth) throw createError(401, 'Not authenticated');
    const profile = await service(req).getProfile(req.auth.userId);
    res.json(profile);
  },
};
