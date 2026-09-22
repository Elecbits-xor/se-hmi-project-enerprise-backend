import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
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

capaRoutes.get(
  '/',
  checkPermission(PERMISSIONS.CAPA.VIEW),
  validateQuery(listCapasQuerySchema),
  capaController.listCapas,
);
capaRoutes.post(
  '/',
  checkPermission(PERMISSIONS.CAPA.CREATE),
  validateBody(createCapaSchema),
  capaController.createCapa,
);
capaRoutes.get('/:id', checkPermission(PERMISSIONS.CAPA.VIEW), capaController.getCapa);
capaRoutes.patch(
  '/:id',
  checkPermission(PERMISSIONS.CAPA.UPDATE),
  validateBody(updateCapaSchema),
  capaController.updateCapa,
);
capaRoutes.post(
  '/:id/close',
  checkPermission(PERMISSIONS.CAPA.CLOSE),
  capaController.closeCapa,
);
