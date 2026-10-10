import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createCapaRepository } from '../capa/capa.repository.js';
import { createInwardRepository } from '../inward/inward.repository.js';
import { createIqcRepository } from '../iqc/iqc.repository.js';
import { createNcrRepository } from '../ncr/ncr.repository.js';
import { createOrdersRepository } from '../orders/orders.repository.js';
import { createOrganizationsRepository } from '../organizations/organizations.repository.js';
import { createPoPiRepository } from '../po-pi/po-pi.repository.js';
import { createAdminOverviewRepository } from './admin-overview.repository.js';
import { createAdminOverviewService } from './admin-overview.service.js';

/**
 * Composition root for the home page. Every module's repository it reuses is bound to the
 * request-scoped db, beside the overview's own consignment reads.
 */
const service = (req: Request) =>
  createAdminOverviewService({
    overviewRepo: createAdminOverviewRepository(req.db),
    organizationsRepo: createOrganizationsRepository(req.db),
    poPiRepo: createPoPiRepository(req.db),
    ordersRepo: createOrdersRepository(req.db),
    inwardRepo: createInwardRepository(req.db),
    iqcRepo: createIqcRepository(req.db),
    ncrRepo: createNcrRepository(req.db),
    capaRepo: createCapaRepository(req.db),
    log: req.log,
  });

/**
 * The admin home. The route chain has already proved the caller belongs to the org and
 * that the console is switched on. There is no extra permission key: a missing module
 * key must not 403 the whole board, and the numbers are the same totals those modules
 * already return.
 */
export const adminOverviewController = {
  get: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(await service(req).get(req.membership.orgId));
  },
};
