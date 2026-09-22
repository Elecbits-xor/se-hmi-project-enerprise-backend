import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { inwardController } from './inward.controller.js';
import { grnController } from '../grn/grn.controller.js';
import { createGrnSchema } from '../grn/grn.schema.js';
import {
  addInwardLineSchema,
  createInwardDiscrepancySchema,
  createInwardFromOrderSchema,
  createInwardSchema,
  gateEntrySchema,
  listInwardsQuerySchema,
  updateInwardDiscrepancySchema,
  updateInwardLineSchema,
  verifyInwardSchema,
} from './inward.schema.js';

/**
 * Inward (receiving) routes for the CUSTOMER portal — mounted at
 * /api/v1/customer/orgs/:orgId/inwards.
 *
 *   GET    /                                      one page of the org's receipts, filtered and sorted
 *   POST   /                                      record a delivery the org is expecting, by hand
 *   GET    /:id                                   one receipt with every line and discrepancy
 *   POST   /:id/lines                             append a line, numbered by the server
 *   PATCH  /:id/lines/:lineId                     edit one line
 *   PATCH  /:id/gate-entry                        record the arrival; expected -> in_progress
 *   POST   /:id/verify                            in_progress -> verified
 *   POST   /:id/discrepancies                     record a discrepancy against this receipt or line
 *   GET    /:id/discrepancies                     list all discrepancies for this receipt
 *   PATCH  /:id/discrepancies/:discrepancyId      update/resolve a discrepancy
 *   POST   /:id/grns                              create a GRN against this receipt
 *
 * A second router below covers the GRN document itself, which is read and transitioned on its own
 * number rather than through its receipt.
 *
 * CUSTOMER TREE ONLY, deliberately. Receiving is org-scoped rather than portal-scoped, so
 * mounting it on the vendor tree would work — but nothing on the vendor face creates a receipt
 * today, and the mount list is this codebase's portal boundary: a feature not mounted on a tree
 * does not exist there, so denial is a 404 from the route table rather than a runtime guard
 * someone must remember to add. Nothing below reads `req.portalType`.
 *
 * Expect that to change. The IQC flow in docs/30 is a FACTORY's receiving dock, and a factory
 * is a vendor face here — as is `free_issue`, material a vendor holds for a customer who still
 * owns it. When either lands, this router gets a vendor sibling driving the same controller
 * (the pattern `orders` and `po-pi` use), not a `req.portalType` branch.
 *
 * The receipt is created BEFORE the truck arrives — that is the point of the `expected`
 * status it lands in. The gate person does not create receipts; they verify against one that
 * is already there, which is why no arrival field is accepted here.
 *
 * Gated per action by permission key, not by role: refusing a member the ability to record an
 * arriving delivery would push the work onto a shared owner login — which costs the actor stamp
 * that is this row's entire audit trail today. An owner grants `inward:gate-entry` to the
 * person at the dock instead.
 *
 * Protected: the caller must present a valid Cognito access token and be a member of the org
 * in the path. `mergeParams` so `:orgId` from the parent mount reaches loadMembership.
 */
export const inwardRoutes = Router({ mergeParams: true });

inwardRoutes.use(authenticate, loadMembership);

inwardRoutes.get(
  '/',
  checkPermission(PERMISSIONS.INWARD.VIEW),
  validateQuery(listInwardsQuerySchema),
  inwardController.list,
);
inwardRoutes.post(
  '/',
  checkPermission(PERMISSIONS.INWARD.CREATE),
  validateBody(createInwardSchema),
  inwardController.create,
);
inwardRoutes.post(
  '/from-order/:orderId',
  checkPermission(PERMISSIONS.INWARD.CREATE),
  validateBody(createInwardFromOrderSchema),
  inwardController.createFromOrder,
);
inwardRoutes.get('/:id', checkPermission(PERMISSIONS.INWARD.VIEW), inwardController.get);

// Lines are nested under their receipt because a line exists only against one: `:id` is what the
// write is scoped and numbered against, not decoration.
inwardRoutes.post(
  '/:id/lines',
  checkPermission(PERMISSIONS.INWARD.UPDATE),
  validateBody(addInwardLineSchema),
  inwardController.addLine,
);
inwardRoutes.patch(
  '/:id/lines/:lineId',
  checkPermission(PERMISSIONS.INWARD.UPDATE),
  validateBody(updateInwardLineSchema),
  inwardController.updateLine,
);

// State transitions. Each is its own path rather than a PATCH on `status`, because each has its
// own payload and its own permitted source states.
inwardRoutes.patch(
  '/:id/gate-entry',
  checkPermission(PERMISSIONS.INWARD.GATE_ENTRY),
  validateBody(gateEntrySchema),
  inwardController.gateEntry,
);
inwardRoutes.post(
  '/:id/verify',
  checkPermission(PERMISSIONS.INWARD.VERIFY),
  validateBody(verifyInwardSchema),
  inwardController.verify,
);

// Discrepancy notes nested under their receipt.
inwardRoutes.post(
  '/:id/discrepancies',
  checkPermission(PERMISSIONS.INWARD_DISCREPANCY.CREATE),
  validateBody(createInwardDiscrepancySchema),
  inwardController.addDiscrepancy,
);
inwardRoutes.get(
  '/:id/discrepancies',
  checkPermission(PERMISSIONS.INWARD_DISCREPANCY.VIEW),
  inwardController.listDiscrepancies,
);
inwardRoutes.patch(
  '/:id/discrepancies/:discrepancyId',
  checkPermission(PERMISSIONS.INWARD_DISCREPANCY.UPDATE),
  validateBody(updateInwardDiscrepancySchema),
  inwardController.updateDiscrepancy,
);

// Nested: a GRN exists only against a receipt, so `:id` is what it is created and checked
// against. Reading one afterwards goes through the router below, keyed by its own id.
inwardRoutes.post(
  '/:id/grns',
  checkPermission(PERMISSIONS.GRN.CREATE),
  validateBody(createGrnSchema),
  grnController.create,
);
