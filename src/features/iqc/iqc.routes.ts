import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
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
  updateTaskSampleSchema,
} from './iqc.schema.js';

/**
 * IQC Settings, Global Masters, and Bench Tasks routes for the CUSTOMER portal.
 * Mounted at `/api/v1/customer/orgs/:orgId/iqc`.
 */
export const iqcRoutes = Router({ mergeParams: true });

iqcRoutes.use(authenticate, loadMembership);

// --- Settings ---------------------------------------------------------------
iqcRoutes.get(
  '/settings',
  checkPermission(PERMISSIONS.IQC_SETTING.VIEW),
  iqcController.getSettings,
);
iqcRoutes.patch(
  '/settings',
  checkPermission(PERMISSIONS.IQC_SETTING.UPDATE),
  validateBody(updateIqcSettingsSchema),
  iqcController.updateSettings,
);

// --- AQL Sampling Plans -----------------------------------------------------
iqcRoutes.get(
  '/aql-plans',
  checkPermission(PERMISSIONS.IQC_AQL_PLAN.VIEW),
  iqcController.listAqlPlans,
);
iqcRoutes.post(
  '/aql-plans',
  checkPermission(PERMISSIONS.IQC_AQL_PLAN.CREATE),
  validateBody(createAqlPlanSchema),
  iqcController.createAqlPlan,
);
iqcRoutes.get(
  '/aql-plans/:id/resolve',
  checkPermission(PERMISSIONS.IQC_AQL_PLAN.VIEW),
  validateQuery(resolveSamplingQuerySchema),
  iqcController.resolveSampling,
);
iqcRoutes.get(
  '/aql-plans/:id/resolve-sampling',
  checkPermission(PERMISSIONS.IQC_AQL_PLAN.VIEW),
  validateQuery(resolveSamplingQuerySchema),
  iqcController.resolveSampling,
);
iqcRoutes.get(
  '/aql-plans/:id',
  checkPermission(PERMISSIONS.IQC_AQL_PLAN.VIEW),
  iqcController.getAqlPlan,
);
iqcRoutes.patch(
  '/aql-plans/:id',
  checkPermission(PERMISSIONS.IQC_AQL_PLAN.UPDATE),
  validateBody(updateAqlPlanSchema),
  iqcController.updateAqlPlan,
);
iqcRoutes.delete(
  '/aql-plans/:id',
  checkPermission(PERMISSIONS.IQC_AQL_PLAN.DELETE),
  iqcController.deleteAqlPlan,
);

// --- Checklists -------------------------------------------------------------
iqcRoutes.get(
  '/checklists',
  checkPermission(PERMISSIONS.IQC_CHECKLIST.VIEW),
  validateQuery(listChecklistsQuerySchema),
  iqcController.listChecklists,
);
iqcRoutes.post(
  '/checklists',
  checkPermission(PERMISSIONS.IQC_CHECKLIST.CREATE),
  validateBody(createChecklistSchema),
  iqcController.createChecklist,
);
iqcRoutes.get(
  '/checklists/:id',
  checkPermission(PERMISSIONS.IQC_CHECKLIST.VIEW),
  iqcController.getChecklist,
);
iqcRoutes.patch(
  '/checklists/:id',
  checkPermission(PERMISSIONS.IQC_CHECKLIST.UPDATE),
  validateBody(updateChecklistSchema),
  iqcController.updateChecklist,
);
iqcRoutes.delete(
  '/checklists/:id',
  checkPermission(PERMISSIONS.IQC_CHECKLIST.DELETE),
  iqcController.deleteChecklist,
);
iqcRoutes.post(
  '/checklists/:id/publish',
  checkPermission(PERMISSIONS.IQC_CHECKLIST.PUBLISH),
  iqcController.publishChecklist,
);

// --- Failure Reasons --------------------------------------------------------
iqcRoutes.get(
  '/failure-reasons',
  checkPermission(PERMISSIONS.IQC_FAILURE_REASON.VIEW),
  validateQuery(listFailureReasonsQuerySchema),
  iqcController.listFailureReasons,
);
iqcRoutes.post(
  '/failure-reasons',
  checkPermission(PERMISSIONS.IQC_FAILURE_REASON.CREATE),
  validateBody(createFailureReasonSchema),
  iqcController.createFailureReason,
);
iqcRoutes.patch(
  '/failure-reasons/:id',
  checkPermission(PERMISSIONS.IQC_FAILURE_REASON.UPDATE),
  validateBody(updateFailureReasonSchema),
  iqcController.updateFailureReason,
);
iqcRoutes.patch(
  '/failure-reasons/:id/toggle-active',
  checkPermission(PERMISSIONS.IQC_FAILURE_REASON.UPDATE),
  iqcController.toggleFailureReasonActive,
);
iqcRoutes.delete(
  '/failure-reasons/:id',
  checkPermission(PERMISSIONS.IQC_FAILURE_REASON.DELETE),
  iqcController.deleteFailureReason,
);

// --- Audit Logs -------------------------------------------------------------
iqcRoutes.get(
  '/audit-logs',
  checkPermission(PERMISSIONS.IQC_AUDIT_LOG.VIEW),
  validateQuery(listIqcAuditLogsQuerySchema),
  iqcController.listAuditLogs,
);

// --- Tasks & Bench Execution (Phase 2) --------------------------------------
iqcRoutes.get(
  '/tasks',
  checkPermission(PERMISSIONS.IQC_TASK.VIEW),
  validateQuery(listIqcTasksQuerySchema),
  iqcController.listTasks,
);
iqcRoutes.get(
  '/tasks/summary',
  checkPermission(PERMISSIONS.IQC_TASK.VIEW),
  iqcController.getTasksSummary,
);
iqcRoutes.post(
  '/tasks/generate-from-grn',
  checkPermission(PERMISSIONS.IQC_TASK.CREATE),
  validateBody(generateTasksFromGrnSchema),
  iqcController.generateTasksFromGrn,
);
iqcRoutes.get(
  '/tasks/:id',
  checkPermission(PERMISSIONS.IQC_TASK.VIEW),
  iqcController.getTask,
);
iqcRoutes.get(
  '/tasks/:id/timeline',
  checkPermission(PERMISSIONS.IQC_TASK.VIEW),
  iqcController.getTaskTimeline,
);
iqcRoutes.post(
  '/tasks/:id/assign',
  checkPermission(PERMISSIONS.IQC_TASK.ASSIGN),
  validateBody(assignTaskSchema),
  iqcController.assignTask,
);
iqcRoutes.patch(
  '/tasks/:id/sample',
  checkPermission(PERMISSIONS.IQC_TASK.START),
  validateBody(updateTaskSampleSchema),
  iqcController.updateTaskSample,
);
iqcRoutes.post(
  '/tasks/:id/start',
  checkPermission(PERMISSIONS.IQC_TASK.START),
  iqcController.startTask,
);
iqcRoutes.post(
  '/tasks/:id/submit',
  checkPermission(PERMISSIONS.IQC_TASK.SUBMIT),
  validateBody(submitInspectionSchema),
  iqcController.submitInspection,
);
iqcRoutes.post(
  '/tasks/:id/approve',
  checkPermission(PERMISSIONS.IQC_TASK.APPROVE),
  validateBody(approveTaskSchema),
  iqcController.approveTask,
);
iqcRoutes.post(
  '/tasks/:id/reject',
  checkPermission(PERMISSIONS.IQC_TASK.REJECT),
  validateBody(rejectTaskSchema),
  iqcController.rejectTask,
);
iqcRoutes.post(
  '/tasks/:id/request-reinspection',
  checkPermission(PERMISSIONS.IQC_TASK.REQUEST_REINSPECTION),
  validateBody(requestReinspectionSchema),
  iqcController.requestReinspection,
);
