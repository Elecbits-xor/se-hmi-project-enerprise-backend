import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { capaController } from './capa.controller.js';
import {
  createCapaSchema,
  listCapasQuerySchema,
  updateCapaSchema,
} from './capa.schema.js';

/**
 * Corrective & Preventive Action (CAPA) routes — mounted at /api/v1/customer/orgs/:orgId/capas.
 *
 *   GET    /                      list and filter CAPAs (status, ncrId, search)
 *   POST   /                      open new 6-section CAPA (linked to NCR or standalone)
 *   GET    /:id                   single CAPA with all investigation & action plans
 *   PATCH  /:id                   update root cause, action plan, verification plan, or status
 *   POST   /:id/close             Quality Leadership sign-off and closure
 *
 * `mergeParams: true` so `:orgId` from the parent router reaches loadMembership.
 */
export const capaRoutes = Router({ mergeParams: true });

capaRoutes.use(authenticate, loadMembership);

capaRoutes.get('/', validateQuery(listCapasQuerySchema), capaController.listCapas);
capaRoutes.post('/', validateBody(createCapaSchema), capaController.createCapa);
capaRoutes.get('/:id', capaController.getCapa);
capaRoutes.patch('/:id', validateBody(updateCapaSchema), capaController.updateCapa);
capaRoutes.post('/:id/close', capaController.closeCapa);
