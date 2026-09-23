import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { ncrController } from './ncr.controller.js';
import {
  approveDispositionSchema,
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
 *
 * `mergeParams: true` so `:orgId` from the parent router reaches loadMembership.
 */
export const ncrRoutes = Router({ mergeParams: true });

ncrRoutes.use(authenticate, loadMembership);

ncrRoutes.get('/', validateQuery(listNcrsQuerySchema), ncrController.listNcrs);
ncrRoutes.get('/summary', ncrController.getNcrSummary);
// Registered ahead of `/:id` so the literal path is not swallowed by the UUID route.
ncrRoutes.get(
  '/eligible-iqc-tasks',
  validateQuery(listEligibleIqcTasksQuerySchema),
  ncrController.listEligibleIqcTasks,
);
ncrRoutes.post('/', validateBody(createNcrSchema), ncrController.createNcr);
ncrRoutes.post('/from-iqc/:iqcTaskId', ncrController.createNcrFromIqc);
ncrRoutes.get('/:id', ncrController.getNcr);
ncrRoutes.patch('/:id', validateBody(updateNcrSchema), ncrController.updateNcr);
ncrRoutes.post(
  '/:id/disposition',
  validateBody(approveDispositionSchema),
  ncrController.approveDisposition,
);
ncrRoutes.post('/:id/close', ncrController.closeNcr);
