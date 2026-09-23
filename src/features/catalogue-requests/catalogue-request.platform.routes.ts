import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { catalogueRequestController } from './catalogue-request.controller.js';
import {
  approveCatalogueRequestSchema,
  listCatalogueRequestsQuerySchema,
  rejectCatalogueRequestSchema,
} from './catalogue-request.schema.js';

/**
 * The staff queue for catalogue requests, mounted at /api/v1/platform/catalogue-requests.
 *
 *   GET  /              every org's requests, both catalogues, pending first
 *   POST /:id/approve   create the entry (as asked, or corrected) and link it to the request
 *   POST /:id/reject    decline, with the reason the org is shown
 *
 * ONE queue for units and packagings alike — staff work a single inbox, and `kind` on each row
 * says which list a decision writes to. Filter by `kind` to work one at a time.
 *
 * A decision is final and cannot be taken twice: the repository re-checks the status under a row
 * lock, so two staff members deciding at once cannot both succeed.
 *
 * Cross-org by nature (no `:orgId`), so the gate is loadPlatformMembership — holding a platform
 * membership IS the capability, and `checkPermission` never appears on this tree.
 */
export const platformCatalogueRequestRoutes = Router();

platformCatalogueRequestRoutes.use(authenticate, loadPlatformMembership);

platformCatalogueRequestRoutes.get(
  '/',
  validateQuery(listCatalogueRequestsQuerySchema),
  catalogueRequestController.list,
);

platformCatalogueRequestRoutes.post(
  '/:id/approve',
  validateBody(approveCatalogueRequestSchema),
  catalogueRequestController.approve,
);

platformCatalogueRequestRoutes.post(
  '/:id/reject',
  validateBody(rejectCatalogueRequestSchema),
  catalogueRequestController.reject,
);
