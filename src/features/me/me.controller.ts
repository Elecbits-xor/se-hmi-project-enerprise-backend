import type { Request, Response } from 'express';
import createError from 'http-errors';
import { portalOf } from '../../middleware/portal.js';
import { bearerToken } from '../../shared/helpers/helpers.js';
import { createMeRepository } from './me.repository.js';
import type { UpdateProfileInput } from './me.schema.js';
import { createMeService } from './me.service.js';

/**
 * HTTP layer for `/me`. `authenticate` has already run, so `req.auth` is set;
 * we return the caller's profile plus the memberships they hold on the portal
 * this request arrived through.
 */
const service = (req: Request) => createMeService({ repo: createMeRepository(req.db) });

export const meController = {
  getMe: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth) throw createError(401, 'Not authenticated');
    const profile = await service(req).getProfile(
      req.auth.userId,
      portalOf(req),
      bearerToken(req),
    );
    res.json(profile);
  },

  /**
   * `/admin/me`. The admin tree binds no portal — admin is a door, not a membership face — so
   * this reads no `portalOf(req)` and answers with the orgs the caller may administer instead.
   */
  getAdminMe: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth) throw createError(401, 'Not authenticated');
    const profile = await service(req).getAdminProfile(req.auth.userId, bearerToken(req));
    res.json(profile);
  },

  update: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth) throw createError(401, 'Not authenticated');
    const data: UpdateProfileInput = req.body;
    const profile = await service(req).updateProfile(
      req.auth.userId,
      portalOf(req),
      bearerToken(req),
      data,
    );
    res.json(profile);
  },
};
