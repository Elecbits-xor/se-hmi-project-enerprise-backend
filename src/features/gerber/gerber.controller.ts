import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createGerberRepository } from './gerber.repository.js';
import { createGerberService } from './gerber.service.js';

/** Composition root: build the Gerber service with a request-scoped repository. */
const service = (req: Request) =>
  createGerberService({ repo: createGerberRepository(req.db) });

/**
 * HTTP layer for Gerber files. `authenticate` + `loadMembership` ran, so the org is
 * resolved from the route and `req.membership` is set.
 */
export const gerberController = {
  getGerberFile: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid Gerber file id');

    res.json(await service(req).getGerberFile(req.membership.orgId, id));
  },
};
