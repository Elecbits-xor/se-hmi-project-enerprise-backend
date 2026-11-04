import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { grnController } from './grn.controller.js';
import {
  addGrnLineSchema,
  cancelGrnSchema,
  grnLabelsQuerySchema,
  issueGrnSchema,
  listGrnsQuerySchema,
  updateGrnLineSchema,
} from './grn.schema.js';

/**
 * GRN routes — mounted at /api/v1/customer/orgs/:orgId/grns.
 *
 *   GET    /                      one page of the org's GRNs
 *   GET    /:id                   one GRN with every carton
 *   POST   /:id/issue             draft -> issued, and the moment stock moves
 *   POST   /:id/cancel            void it, reversing whatever it credited
 *   POST   /:id/lines             add a carton to a draft
 *   PATCH  /:id/lines/:lineId     edit a carton of a draft: lot, count, verdict
 *   DELETE /:id/lines/:lineId     remove a carton from a draft
 *
 * Its own tree rather than paths nested under the receipt: a GRN is read and transitioned by its own
 * number, so nesting would make a client carry two ids to reach one document. Creating one IS nested
 * — see features/inward/inward.routes.ts — because that is the only operation belonging to a receipt
 * rather than to the document.
 *
 * `mergeParams` so `:orgId` from the parent mount reaches loadMembership.
 */
export const grnRoutes = Router({ mergeParams: true });

grnRoutes.use(authenticate, loadMembership);

grnRoutes.get(
  '/',
  checkPermission(PERMISSIONS.GRN.VIEW),
  validateQuery(listGrnsQuerySchema),
  grnController.list,
);
grnRoutes.get('/:id', checkPermission(PERMISSIONS.GRN.VIEW), grnController.get);
// Printing a label reads the GRN, so it needs no more than seeing it.
grnRoutes.get(
  '/:id/labels',
  checkPermission(PERMISSIONS.GRN.VIEW),
  validateQuery(grnLabelsQuerySchema),
  grnController.labels,
);
grnRoutes.post(
  '/:id/issue',
  checkPermission(PERMISSIONS.GRN.ISSUE),
  validateBody(issueGrnSchema),
  grnController.issue,
);
grnRoutes.post(
  '/:id/cancel',
  checkPermission(PERMISSIONS.GRN.CANCEL),
  validateBody(cancelGrnSchema),
  grnController.cancel,
);

// Cartons of a draft. Every one of these is refused once the document is issued: the labels are out
// and the stock has moved, so a correction is a cancellation and a new document.
grnRoutes.post(
  '/:id/lines',
  checkPermission(PERMISSIONS.GRN.UPDATE),
  validateBody(addGrnLineSchema),
  grnController.addLine,
);
grnRoutes.patch(
  '/:id/lines/:lineId',
  checkPermission(PERMISSIONS.GRN.UPDATE),
  validateBody(updateGrnLineSchema),
  grnController.updateLine,
);
grnRoutes.delete(
  '/:id/lines/:lineId',
  checkPermission(PERMISSIONS.GRN.UPDATE),
  grnController.removeLine,
);
