import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { capaController } from './capa.controller.js';
import {
  createCapaSchema,
  listCapasQuerySchema,
  listEligibleNcrsQuerySchema,
  updateCapaSchema,
} from './capa.schema.js';

/**
 * Corrective & Preventive Action (CAPA) routes — mounted at /api/v1/customer/orgs/:orgId/capas.
 *
 *   GET    /                      list and filter CAPAs (status, ncrId, search)
 *   GET    /eligible-ncrs         the NCRs a CAPA can be opened against — the picker
 *   POST   /                      open new 6-section CAPA against an NCR
 *   GET    /:id                   single CAPA with all investigation & action plans
 *   PATCH  /:id                   update root cause, action plan, verification plan, or status
 *   POST   /:id/close             Quality Leadership sign-off and closure
 *
 * `mergeParams: true` so `:orgId` from the parent router reaches loadMembership.
 */
export const capaRoutes = Router({ mergeParams: true });

capaRoutes.use(authenticate, loadMembership);

capaRoutes.get('/', validateQuery(listCapasQuerySchema), capaController.listCapas);
// Registered ahead of `/:id` so the literal path is not swallowed by the UUID route.
capaRoutes.get(
  '/eligible-ncrs',
  validateQuery(listEligibleNcrsQuerySchema),
  capaController.listEligibleNcrs,
);
capaRoutes.post('/', validateBody(createCapaSchema), capaController.createCapa);
capaRoutes.get('/:id', capaController.getCapa);
capaRoutes.patch('/:id', validateBody(updateCapaSchema), capaController.updateCapa);
capaRoutes.post('/:id/close', capaController.closeCapa);
