import type { Request, Response } from 'express';
import { createFxRepository } from './fx.repository.js';
import { createFxService } from './fx.service.js';

/**
 * HTTP layer for the exchange rates. Portal-neutral and not org-scoped: a rate is the same fact
 * for every caller, so there is nothing here to bound by tenant.
 */
const fxService = (req: Request) => createFxService({ repo: createFxRepository(req.db) });

export const fxController = {
  /** Every supported pair, both directions, as of today. */
  listRates: async (req: Request, res: Response): Promise<void> => {
    const rates = await fxService(req).listRates();
    res.json({ rates });
  },
};
