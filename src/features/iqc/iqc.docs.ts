import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  approveTaskSchema,
  aqlPlanListResponseSchema,
  aqlPlanResponseSchema,
  assignTaskSchema,
  checklistListResponseSchema,
  checklistResponseSchema,
  createAqlPlanSchema,
  createChecklistSchema,
  createFailureReasonSchema,
  failureReasonListResponseSchema,
  failureReasonResponseSchema,
  generateTasksFromGrnSchema,
  iqcAuditLogListResponseSchema,
  iqcSettingsResponseSchema,
  iqcTaskListResponseSchema,
  iqcTaskResponseSchema,
  iqcTasksSummaryResponseSchema,
  iqcTaskTimelineResponseSchema,
  listChecklistsQuerySchema,
  listFailureReasonsQuerySchema,
  listIqcAuditLogsQuerySchema,
  listIqcTasksQuerySchema,
  rejectTaskSchema,
  requestReinspectionSchema,
  resolveSamplingQuerySchema,
  samplingResolutionResponseSchema,
  submitInspectionSchema,
  updateAqlPlanSchema,
  updateChecklistSchema,
  updateFailureReasonSchema,
  updateIqcSettingsSchema,
  updateTaskSampleSchema,
} from './iqc.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });
const itemParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });

const commonErrors = {
  401: errorResponse('Not authenticated'),
  403: errorResponse('Not a member of the organization'),
  default: errorResponse('Unexpected error'),
};

export const registerIqcDocs = (registry: OpenAPIRegistry): void => {
  // --- Settings -------------------------------------------------------------
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/iqc/settings',
    tags: ['IQC Masters & Settings'],
    summary: 'Get IQC control settings',
    description:
      'Returns the organization quality control settings (such as mandatory QC Manager approval). Automatically provisions default settings if not yet seeded.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam },
    responses: {
      200: jsonResponse('IQC Settings', iqcSettingsResponseSchema),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/iqc/settings',
    tags: ['IQC Masters & Settings'],
    summary: 'Update IQC control settings',
    description:
      'Updates IQC policies (e.g. enabling or disabling QC Manager sign-off gate before lot release). Writes an audit event.',
    security: [{ bearerAuth: [] }],
    request: {
      params: orgParam,
      body: jsonBody(updateIqcSettingsSchema),
    },
    responses: {
      200: jsonResponse('Updated settings', iqcSettingsResponseSchema),
      ...commonErrors,
    },
  });

  // --- AQL Sampling Plans ---------------------------------------------------
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/iqc/aql-plans',
    tags: ['IQC Masters & Settings'],
    summary: 'List AQL sampling plans',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam },
    responses: {
      200: jsonResponse('List of AQL plans', aqlPlanListResponseSchema),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/iqc/aql-plans',
    tags: ['IQC Masters & Settings'],
    summary: 'Create an AQL sampling plan',
    description:
      'Creates a new AQL sampling plan with lot size brackets, sample sizes, and Accept/Reject defect limits.',
    security: [{ bearerAuth: [] }],
    request: {
      params: orgParam,
      body: jsonBody(createAqlPlanSchema),
    },
    responses: {
      201: jsonResponse('Created AQL plan', aqlPlanResponseSchema),
      409: errorResponse('Plan code already exists'),
      422: errorResponse('Invalid or overlapping brackets'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/iqc/aql-plans/{id}',
    tags: ['IQC Masters & Settings'],
    summary: 'Get AQL plan by ID',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      200: jsonResponse('AQL plan details', aqlPlanResponseSchema),
      404: errorResponse('Plan not found'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/iqc/aql-plans/{id}',
    tags: ['IQC Masters & Settings'],
    summary: 'Update AQL plan',
    description:
      'Updates plan metadata or brackets. Updating brackets automatically increments the plan version.',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      body: jsonBody(updateAqlPlanSchema),
    },
    responses: {
      200: jsonResponse('Updated AQL plan', aqlPlanResponseSchema),
      404: errorResponse('Plan not found'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/customer/orgs/{orgId}/iqc/aql-plans/{id}',
    tags: ['IQC Masters & Settings'],
    summary: 'Delete AQL plan',
    description:
      'Deletes an AQL plan. Refused with 409 Conflict if referenced by active inspection profiles.',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      204: { description: 'Plan deleted' },
      404: errorResponse('Plan not found'),
      409: errorResponse('Plan is in use'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/iqc/aql-plans/{id}/resolve',
    tags: ['IQC Masters & Settings'],
    summary: 'Resolve sampling limits for a lot size',
    description:
      'Dynamically calculates the sample code letter, sample size, and Ac/Re limits for a specific received quantity under this plan.',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      query: resolveSamplingQuerySchema,
    },
    responses: {
      200: jsonResponse('Sampling limits resolved', samplingResolutionResponseSchema),
      404: errorResponse('Plan not found'),
      ...commonErrors,
    },
  });

  // --- Checklists -----------------------------------------------------------
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/iqc/checklists',
    tags: ['IQC Masters & Settings'],
    summary: 'List checklists',
    security: [{ bearerAuth: [] }],
    request: {
      params: orgParam,
      query: listChecklistsQuerySchema,
    },
    responses: {
      200: jsonResponse('List of checklists', checklistListResponseSchema),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/iqc/checklists',
    tags: ['IQC Masters & Settings'],
    summary: 'Create or publish a checklist version',
    security: [{ bearerAuth: [] }],
    request: {
      params: orgParam,
      body: jsonBody(createChecklistSchema),
    },
    responses: {
      201: jsonResponse('Published checklist', checklistResponseSchema),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/iqc/checklists/{id}',
    tags: ['IQC Masters & Settings'],
    summary: 'Get checklist by ID',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      200: jsonResponse('Checklist details', checklistResponseSchema),
      404: errorResponse('Checklist not found'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/iqc/checklists/{id}',
    tags: ['IQC Masters & Settings'],
    summary: 'Update checklist',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      body: jsonBody(updateChecklistSchema),
    },
    responses: {
      200: jsonResponse('Updated checklist', checklistResponseSchema),
      404: errorResponse('Checklist not found'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/customer/orgs/{orgId}/iqc/checklists/{id}',
    tags: ['IQC Masters & Settings'],
    summary: 'Delete checklist',
    description:
      'Deletes a checklist version. Refused with 409 Conflict if linked to active inspection profiles.',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      204: { description: 'Checklist deleted' },
      404: errorResponse('Checklist not found'),
      409: errorResponse('Checklist in use'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/iqc/checklists/{id}/publish',
    tags: ['IQC Masters & Settings'],
    summary: 'Publish checklist',
    description: 'Marks a checklist as active and records publication audit log.',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      200: jsonResponse('Published checklist', checklistResponseSchema),
      404: errorResponse('Checklist not found'),
      ...commonErrors,
    },
  });

  // --- Failure Reasons ------------------------------------------------------
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/iqc/failure-reasons',
    tags: ['IQC Masters & Settings'],
    summary: 'List failure reasons',
    security: [{ bearerAuth: [] }],
    request: {
      params: orgParam,
      query: listFailureReasonsQuerySchema,
    },
    responses: {
      200: jsonResponse('List of failure reasons', failureReasonListResponseSchema),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/iqc/failure-reasons',
    tags: ['IQC Masters & Settings'],
    summary: 'Create failure reason',
    security: [{ bearerAuth: [] }],
    request: {
      params: orgParam,
      body: jsonBody(createFailureReasonSchema),
    },
    responses: {
      201: jsonResponse('Created failure reason', failureReasonResponseSchema),
      409: errorResponse('Reason code already exists'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/iqc/failure-reasons/{id}',
    tags: ['IQC Masters & Settings'],
    summary: 'Update failure reason',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      body: jsonBody(updateFailureReasonSchema),
    },
    responses: {
      200: jsonResponse('Updated failure reason', failureReasonResponseSchema),
      404: errorResponse('Failure reason not found'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/iqc/failure-reasons/{id}/toggle-active',
    tags: ['IQC Masters & Settings'],
    summary: 'Toggle failure reason active state',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      200: jsonResponse('Updated failure reason status', failureReasonResponseSchema),
      404: errorResponse('Failure reason not found'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/customer/orgs/{orgId}/iqc/failure-reasons/{id}',
    tags: ['IQC Masters & Settings'],
    summary: 'Delete failure reason',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      204: { description: 'Failure reason deleted' },
      404: errorResponse('Failure reason not found'),
      ...commonErrors,
    },
  });

  // --- Audit Logs -----------------------------------------------------------
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/iqc/audit-logs',
    tags: ['IQC Masters & Settings'],
    summary: 'List IQC audit events',
    description:
      'Returns the append-only ledger of IQC configuration changes with resolved actor names.',
    security: [{ bearerAuth: [] }],
    request: {
      params: orgParam,
      query: listIqcAuditLogsQuerySchema,
    },
    responses: {
      200: jsonResponse('List of IQC audit events', iqcAuditLogListResponseSchema),
      ...commonErrors,
    },
  });

  // --- IQC Tasks & Bench Execution (Phase 2) ---------------------------------
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/iqc/tasks',
    tags: ['IQC Tasks & Bench Execution'],
    summary: 'List IQC execution tasks',
    description:
      'Returns paginated list of IQC tasks with dynamic join on GRN lines, supplier names, material kinds, and inspector names.',
    security: [{ bearerAuth: [] }],
    request: {
      params: orgParam,
      query: listIqcTasksQuerySchema,
    },
    responses: {
      200: jsonResponse('List of IQC tasks', iqcTaskListResponseSchema),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/iqc/tasks/summary',
    tags: ['IQC Tasks & Bench Execution'],
    summary: 'Get IQC task status counter summary',
    description:
      'Returns task status counts for task board headers (all, awaitingIqc, inProgress, pendingApproval, approved, rejected, qualityHold).',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam },
    responses: {
      200: jsonResponse('Task summary counters', iqcTasksSummaryResponseSchema),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/iqc/tasks/generate-from-grn',
    tags: ['IQC Tasks & Bench Execution'],
    summary: 'Generate IQC tasks from GRN',
    description:
      'Generates IQC tasks on Quality Hold for all uninspected lines on the specified GRN, matching appropriate checklists and AQL sampling brackets.',
    security: [{ bearerAuth: [] }],
    request: {
      params: orgParam,
      body: jsonBody(generateTasksFromGrnSchema),
    },
    responses: {
      201: jsonResponse('Created IQC tasks', iqcTaskListResponseSchema),
      404: errorResponse('GRN lines not found'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/iqc/tasks/{id}',
    tags: ['IQC Tasks & Bench Execution'],
    summary: 'Get single IQC task details',
    description:
      'Returns detailed task card including full checklist parameters, prior inspection results, defects, and re-inspection history.',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      200: jsonResponse('IQC Task details', iqcTaskResponseSchema),
      404: errorResponse('Task not found'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/iqc/tasks/{id}/timeline',
    tags: ['IQC Tasks & Bench Execution'],
    summary: 'Get IQC task lifecycle audit timeline',
    description:
      'Returns chronological audit trail of all lifecycle events for this inspection lot (generation, assignment, bench start, submission, manager approval/rejection).',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      200: jsonResponse('IQC Task lifecycle timeline', iqcTaskTimelineResponseSchema),
      404: errorResponse('Task not found'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/iqc/tasks/{id}/assign',
    tags: ['IQC Tasks & Bench Execution'],
    summary: 'Assign IQC task to inspector',
    description: 'Assigns the task to an operator / inspector with an optional due date.',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      body: jsonBody(assignTaskSchema),
    },
    responses: {
      200: jsonResponse('Assigned IQC task', iqcTaskResponseSchema),
      404: errorResponse('Task not found'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/iqc/tasks/{id}/sample',
    tags: ['IQC Tasks & Bench Execution'],
    summary: 'Update IQC task sampling parameters',
    description:
      'Updates sampling plan/method (100% inspection, custom sample size, or AQL plan) before physical bench inspection begins. Recomputes sampleSize and requiredInspQty.',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      body: jsonBody(updateTaskSampleSchema),
    },
    responses: {
      200: jsonResponse(
        'Updated IQC task with new sampling parameters',
        iqcTaskResponseSchema,
      ),
      404: errorResponse('Task not found'),
      409: errorResponse(
        'Sample parameters can only be edited before physical inspection starts',
      ),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/iqc/tasks/{id}/start',
    tags: ['IQC Tasks & Bench Execution'],
    summary: 'Start bench inspection',
    description:
      'Transitions task from awaiting_iqc or reinspection_requested to in_progress, recording the current operator.',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      200: jsonResponse('Started IQC task', iqcTaskResponseSchema),
      404: errorResponse('Task not found'),
      409: errorResponse('Task cannot be started from current status'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/iqc/tasks/{id}/submit',
    tags: ['IQC Tasks & Bench Execution'],
    summary: 'Submit bench inspection results',
    description:
      'Submits parameter evaluations, measurements, and defect summary. Auto-releases to stock if clean pass and manager approval is disabled, otherwise moves to pending_approval.',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      body: jsonBody(submitInspectionSchema),
    },
    responses: {
      200: jsonResponse('Submitted IQC task', iqcTaskResponseSchema),
      404: errorResponse('Task not found'),
      422: errorResponse('Invalid quantity split or validation failure'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/iqc/tasks/{id}/approve',
    tags: ['IQC Tasks & Bench Execution'],
    summary: 'QC Manager electronic release sign-off',
    description:
      'QC Manager signs off and approves the lot. Lifts quality hold (quality_hold = false), sets status to approved, and releases accepted units into usable inventory stock.',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      body: jsonBody(approveTaskSchema),
    },
    responses: {
      200: jsonResponse('Approved IQC task with stock released', iqcTaskResponseSchema),
      404: errorResponse('Task not found'),
      409: errorResponse('Task already approved'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/iqc/tasks/{id}/reject',
    tags: ['IQC Tasks & Bench Execution'],
    summary: 'QC Manager reject lot',
    description:
      'QC Manager rejects the lot. Retains quality hold (quality_hold = true), sets status to rejected, and preserves quarantine status for Return-To-Vendor (RTV).',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      body: jsonBody(rejectTaskSchema),
    },
    responses: {
      200: jsonResponse('Rejected IQC task', iqcTaskResponseSchema),
      404: errorResponse('Task not found'),
      409: errorResponse('Task already rejected'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/iqc/tasks/{id}/request-reinspection',
    tags: ['IQC Tasks & Bench Execution'],
    summary: 'QC Manager request re-inspection',
    description:
      'QC Manager sends lot back to the bench for re-inspection with a specific directive. Archives prior run into reinspection_history and increments reinspection_count.',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      body: jsonBody(requestReinspectionSchema),
    },
    responses: {
      200: jsonResponse('Task returned for re-inspection', iqcTaskResponseSchema),
      404: errorResponse('Task not found'),
      ...commonErrors,
    },
  });
};
