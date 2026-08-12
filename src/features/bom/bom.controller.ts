import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createBomRepository } from './bom.repository.js';
import type { UpdateBomInput } from './bom.schema.js';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createBomService } from './bom.service.js';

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
    if (!isUuid(id)) throw createError(400, 'Invalid BOM file id');

    res.json(await service(req).getBomFile(req.membership.orgId, id));
  },

  updateBom: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid BOM file id');

    const { updatedBom }: UpdateBomInput = req.body;
    res.json(await service(req).updateBom(req.membership.orgId, id, updatedBom));
  },

  /**
   * Platform (god-mode) variants: same fetch/save, but the org comes from the path. The route
   * confirmed the caller is platform staff and that the org exists (loadTargetOrg); a BOM id
   * from another org still stays hidden as a 404 (the lookup is org-scoped).
   */
  getBomFileForOrg: async (req: Request, res: Response): Promise<void> => {
    const { orgId, id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid BOM file id');

    res.json(await service(req).getBomFile(orgId, id));
  },

  updateBomForOrg: async (req: Request, res: Response): Promise<void> => {
    const { orgId, id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid BOM file id');

    const { updatedBom }: UpdateBomInput = req.body;
    res.json(await service(req).updateBom(orgId, id, updatedBom));
  },
};
