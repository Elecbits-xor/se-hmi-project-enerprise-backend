import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { ncrController } from './ncr.controller.js';
import { ncrReturnNoteRoutes } from './ncr.return-note.routes.js';
import {
  approveDispositionSchema,
  closeNcrSchema,
  createNcrSchema,
  listEligibleIqcTasksQuerySchema,
  listNcrsQuerySchema,
  updateNcrSchema,
} from './ncr.schema.js';

/**
 * Non-Conformance Report (NCR) routes — mounted at /api/v1/customer/orgs/:orgId/ncrs.
 *
 *   GET    /                      list and filter NCRs (status, materialKind, severity, iqcTaskId, search)
 *   GET    /summary               aggregated KPI counters across statuses and severities
 *   GET    /eligible-iqc-tasks    failed inspections with no active NCR — the raise-NCR picker
 *   POST   /                      raise an NCR against a failed IQC inspection
 *   POST   /from-iqc/:iqcTaskId   1-click create prefilled NCR from defective IQC inspection task
 *   GET    /:id                   single NCR with disposition details
 *   PATCH  /:id                   update deficiency, severity, due date, or bump revision
 *   POST   /:id/disposition       Quality Manager approves material disposition
 *   POST   /:id/close             Stores / QA signs off after physical disposition execution
 *   *      /return-notes/...      vendor return notes (see ncr.return-note.routes.ts)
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
// Mounted ahead of `/:id` so `return-notes` is not read as an NCR id.
ncrRoutes.use('/return-notes', ncrReturnNoteRoutes);
// Registered ahead of `/:id` so the literal path is not swallowed by the UUID route.
ncrRoutes.get(
  '/eligible-iqc-tasks',
  checkPermission(PERMISSIONS.NCR.CREATE),
  validateQuery(listEligibleIqcTasksQuerySchema),
  ncrController.listEligibleIqcTasks,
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
// The report is a reading of the NCR, so it needs no more than seeing the NCR.
ncrRoutes.get(
  '/:id/report',
  checkPermission(PERMISSIONS.NCR.VIEW),
  ncrController.getNcrReport,
);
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
  validateBody(closeNcrSchema),
  ncrController.closeNcr,
);
