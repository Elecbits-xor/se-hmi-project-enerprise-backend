import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { iqcController } from './iqc.controller.js';
import {
  approveTaskSchema,
  assignTaskSchema,
  createAqlPlanSchema,
  createChecklistSchema,
  createFailureReasonSchema,
  generateTasksFromGrnSchema,
  listChecklistsQuerySchema,
  listFailureReasonsQuerySchema,
  listIqcAuditLogsQuerySchema,
  listIqcTasksQuerySchema,
  rejectTaskSchema,
  requestReinspectionSchema,
  resolveSamplingQuerySchema,
  submitInspectionSchema,
  updateAqlPlanSchema,
  updateChecklistSchema,
  updateFailureReasonSchema,
  updateIqcSettingsSchema,
} from './iqc.schema.js';

/**
 * IQC Settings, Global Masters, and Bench Tasks routes for the CUSTOMER portal.
 * Mounted at `/api/v1/customer/orgs/:orgId/iqc`.
 */
export const iqcRoutes = Router({ mergeParams: true });

iqcRoutes.use(authenticate, loadMembership);

// --- Settings ---------------------------------------------------------------
iqcRoutes.get('/settings', iqcController.getSettings);
iqcRoutes.patch(
  '/settings',
  validateBody(updateIqcSettingsSchema),
  iqcController.updateSettings,
);

// --- AQL Sampling Plans -----------------------------------------------------
iqcRoutes.get('/aql-plans', iqcController.listAqlPlans);
iqcRoutes.post(
  '/aql-plans',
  validateBody(createAqlPlanSchema),
  iqcController.createAqlPlan,
);
iqcRoutes.get(
  '/aql-plans/:id/resolve',
  validateQuery(resolveSamplingQuerySchema),
  iqcController.resolveSampling,
);
iqcRoutes.get(
  '/aql-plans/:id/resolve-sampling',
  validateQuery(resolveSamplingQuerySchema),
  iqcController.resolveSampling,
);
iqcRoutes.get('/aql-plans/:id', iqcController.getAqlPlan);
iqcRoutes.patch(
  '/aql-plans/:id',
  validateBody(updateAqlPlanSchema),
  iqcController.updateAqlPlan,
);
iqcRoutes.delete('/aql-plans/:id', iqcController.deleteAqlPlan);

// --- Checklists -------------------------------------------------------------
iqcRoutes.get(
  '/checklists',
  validateQuery(listChecklistsQuerySchema),
  iqcController.listChecklists,
);
iqcRoutes.post(
  '/checklists',
  validateBody(createChecklistSchema),
  iqcController.createChecklist,
);
iqcRoutes.get('/checklists/:id', iqcController.getChecklist);
iqcRoutes.patch(
  '/checklists/:id',
  validateBody(updateChecklistSchema),
  iqcController.updateChecklist,
);
iqcRoutes.delete('/checklists/:id', iqcController.deleteChecklist);
iqcRoutes.post('/checklists/:id/publish', iqcController.publishChecklist);

// --- Failure Reasons --------------------------------------------------------
iqcRoutes.get(
  '/failure-reasons',
  validateQuery(listFailureReasonsQuerySchema),
  iqcController.listFailureReasons,
);
iqcRoutes.post(
  '/failure-reasons',
  validateBody(createFailureReasonSchema),
  iqcController.createFailureReason,
);
iqcRoutes.patch(
  '/failure-reasons/:id',
  validateBody(updateFailureReasonSchema),
  iqcController.updateFailureReason,
);
iqcRoutes.patch(
  '/failure-reasons/:id/toggle-active',
  iqcController.toggleFailureReasonActive,
);
iqcRoutes.delete('/failure-reasons/:id', iqcController.deleteFailureReason);

// --- Audit Logs -------------------------------------------------------------
iqcRoutes.get(
  '/audit-logs',
  validateQuery(listIqcAuditLogsQuerySchema),
  iqcController.listAuditLogs,
);

// --- Tasks & Bench Execution (Phase 2) --------------------------------------
iqcRoutes.get('/tasks', validateQuery(listIqcTasksQuerySchema), iqcController.listTasks);
iqcRoutes.get('/tasks/summary', iqcController.getTasksSummary);
iqcRoutes.post(
  '/tasks/generate-from-grn',
  validateBody(generateTasksFromGrnSchema),
  iqcController.generateTasksFromGrn,
);
iqcRoutes.get('/tasks/:id', iqcController.getTask);
iqcRoutes.get('/tasks/:id/timeline', iqcController.getTaskTimeline);
iqcRoutes.post(
  '/tasks/:id/assign',
  validateBody(assignTaskSchema),
  iqcController.assignTask,
);
iqcRoutes.post('/tasks/:id/start', iqcController.startTask);
iqcRoutes.post(
  '/tasks/:id/submit',
  validateBody(submitInspectionSchema),
  iqcController.submitInspection,
);
iqcRoutes.post(
  '/tasks/:id/approve',
  validateBody(approveTaskSchema),
  iqcController.approveTask,
);
iqcRoutes.post(
  '/tasks/:id/reject',
  validateBody(rejectTaskSchema),
  iqcController.rejectTask,
);
iqcRoutes.post(
  '/tasks/:id/request-reinspection',
  validateBody(requestReinspectionSchema),
  iqcController.requestReinspection,
);
