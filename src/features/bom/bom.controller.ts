import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createBomRepository } from './bom.repository.js';
import type { UpdateBomInput } from './bom.schema.js';
import { createBomService } from './bom.service.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Composition root: build the BOM service with a request-scoped repository. */
const service = (req: Request) => createBomService({ repo: createBomRepository(req.db) });

/**
 * HTTP layer for BOM files. `authenticate` + `loadMembership` ran, so the org is
 * resolved from the route and `req.membership` is set.
 */
export const bomController = {
  getBomFile: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const { id } = req.params;
    if (!UUID_RE.test(id)) throw createError(400, 'Invalid BOM file id');

    res.json(await service(req).getBomFile(req.membership.orgId, id));
  },

  updateBom: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const { id } = req.params;
    if (!UUID_RE.test(id)) throw createError(400, 'Invalid BOM file id');

    const { updatedBom }: UpdateBomInput = req.body;
    res.json(await service(req).updateBom(req.membership.orgId, id, updatedBom));
  },
};
