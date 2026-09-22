import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { ncrController } from './ncr.controller.js';
import {
  approveDispositionSchema,
  createNcrSchema,
  listNcrsQuerySchema,
  updateNcrSchema,
} from './ncr.schema.js';

/**
 * Non-Conformance Report (NCR) routes — mounted at /api/v1/customer/orgs/:orgId/ncrs.
 *
 *   GET    /                      list and filter NCRs (status, materialKind, severity, iqcTaskId, search)
 *   GET    /summary               aggregated KPI counters across statuses and severities
 *   POST   /                      raise manual floor NCR (e.g. SMT line defect)
 *   POST   /from-iqc/:iqcTaskId   1-click create prefilled NCR from defective IQC inspection task
 *   GET    /:id                   single NCR with disposition details
 *   PATCH  /:id                   update deficiency, severity, due date, or bump revision
 *   POST   /:id/disposition       Quality Manager approves material disposition
 *   POST   /:id/close             Stores / QA signs off after physical disposition execution
 *
 * `mergeParams: true` so `:orgId` from the parent router reaches loadMembership.
 */
export const ncrRoutes = Router({ mergeParams: true });

ncrRoutes.use(authenticate, loadMembership);

ncrRoutes.get(
  '/',
  checkPermission(PERMISSIONS.NCR.VIEW),
  validateQuery(listNcrsQuerySchema),
  ncrController.listNcrs,
);
ncrRoutes.get(
  '/summary',
  checkPermission(PERMISSIONS.NCR_SUMMARY.VIEW),
  ncrController.getNcrSummary,
);
ncrRoutes.post(
  '/',
  checkPermission(PERMISSIONS.NCR.CREATE),
  validateBody(createNcrSchema),
  ncrController.createNcr,
);
ncrRoutes.post(
  '/from-iqc/:iqcTaskId',
  checkPermission(PERMISSIONS.NCR_FROM_IQC.CREATE),
  ncrController.createNcrFromIqc,
);
ncrRoutes.get('/:id', checkPermission(PERMISSIONS.NCR.VIEW), ncrController.getNcr);
ncrRoutes.patch(
  '/:id',
  checkPermission(PERMISSIONS.NCR.UPDATE),
  validateBody(updateNcrSchema),
  ncrController.updateNcr,
);
ncrRoutes.post(
  '/:id/disposition',
  checkPermission(PERMISSIONS.NCR.DISPOSITION),
  validateBody(approveDispositionSchema),
  ncrController.approveDisposition,
);
ncrRoutes.post(
  '/:id/close',
  checkPermission(PERMISSIONS.NCR.CLOSE),
  ncrController.closeNcr,
);
