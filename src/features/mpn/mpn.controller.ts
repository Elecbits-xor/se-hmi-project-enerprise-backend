import type { Request, Response } from 'express';
import { getComponentsDb } from '../../db/componentsClient.js';
import { createMpnRepository } from './mpn.repository.js';
import type { MpnLookupInput } from './mpn.schema.js';
import { createMpnService } from './mpn.service.js';

/**
 * Composition root: wire the service against the external components DB. Resolved
 * per request (lazily) so a disabled/misconfigured catalog surfaces as a clean
 * error here rather than crashing at import time.
 */
const service = () => createMpnService({ repo: createMpnRepository(getComponentsDb()) });

/** HTTP layer for MPN lookups. `authenticate` ran, so the caller has a valid token. */
export const mpnController = {
  lookup: async (req: Request, res: Response): Promise<void> => {
    const { mpns }: MpnLookupInput = req.body;
    res.json(await service().lookup(mpns));
  },
};
