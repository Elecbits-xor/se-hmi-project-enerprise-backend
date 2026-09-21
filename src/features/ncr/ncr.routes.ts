import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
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

ncrRoutes.get('/', validateQuery(listNcrsQuerySchema), ncrController.listNcrs);
ncrRoutes.get('/summary', ncrController.getNcrSummary);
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
