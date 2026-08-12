import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createPnpRepository } from './pnp.repository.js';
import type { UpdatePnpInput } from './pnp.schema.js';
import { createPnpService } from './pnp.service.js';

/** Composition root: build the PNP service with a request-scoped repository. */
const service = (req: Request) => createPnpService({ repo: createPnpRepository(req.db) });

/**
 * HTTP layer for PNP files. `authenticate` + `loadMembership` ran, so the org is
 * resolved from the route and `req.membership` is set.
 */
export const pnpController = {
  getPnpFile: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid PNP file id');

    res.json(await service(req).getPnpFile(req.membership.orgId, id));
  },

  updatePnp: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid PNP file id');

    const { updatedPnp }: UpdatePnpInput = req.body;
    res.json(await service(req).updatePnp(req.membership.orgId, id, updatedPnp));
  },

  /**
   * Platform (god-mode) variants: fetch/save any org's Pick & Place file. The org comes from
   * the path (route confirmed platform staff + org exists via loadTargetOrg); the lookup is
   * org-scoped, so a PNP id from another org stays hidden as a 404.
   */
  getPnpFileForOrg: async (req: Request, res: Response): Promise<void> => {
    const { orgId, id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid PNP file id');

    res.json(await service(req).getPnpFile(orgId, id));
  },

  updatePnpForOrg: async (req: Request, res: Response): Promise<void> => {
    const { orgId, id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid PNP file id');

    const { updatedPnp }: UpdatePnpInput = req.body;
    res.json(await service(req).updatePnp(orgId, id, updatedPnp));
  },
};
