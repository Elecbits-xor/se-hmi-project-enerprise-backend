import createError from 'http-errors';
import {
  toAqlPlanDto,
  toChecklistDto,
  toFailureReasonDto,
  toIqcAuditLogDto,
  toIqcSettingsDto,
  toIqcTaskDto,
  toIqcTaskListItemDto,
} from './iqc.dto.js';
import type { AqlBracket, ChecklistItem, MaterialKind } from './iqc.types.js';
import type { IqcAqlPlanRow, IqcChecklistRow } from '../../db/schema/iqc.js';
import type { IqcRepository } from './iqc.repository.js';
import type {
  ApproveTaskInput,
  AqlPlanListResponse,
  AqlPlanResponse,
  AssignTaskInput,
  ChecklistListResponse,
  ChecklistResponse,
  CreateAqlPlanInput,
  CreateChecklistInput,
  CreateFailureReasonInput,
  FailureReasonListResponse,
  FailureReasonResponse,
  IqcAuditLogListResponse,
  IqcSettingsResponse,
  IqcTaskListResponse,
  IqcTaskResponse,
  IqcTasksSummaryResponse,
  IqcTaskTimelineResponse,
  IqcTimelineItem,
  ListChecklistsQuery,
  ListFailureReasonsQuery,
  ListIqcAuditLogsQuery,
  ListIqcTasksQuery,
  RejectTaskInput,
  RequestReinspectionInput,
  SamplingResolutionResponse,
  SubmitInspectionInput,
  UpdateAqlPlanInput,
  UpdateChecklistInput,
  UpdateFailureReasonInput,
  UpdateIqcSettingsInput,
  UpdateTaskSampleInput,
} from './iqc.schema.js';

const validateBrackets = (brackets: AqlBracket[]): void => {
  const sorted = [...brackets].sort((a, b) => a.min - b.min);

  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i]!;
    if (r.max < r.min) {
      throw createError(
        422,
        `Bracket ${r.code}: Maximum lot size (${r.max}) cannot be less than minimum (${r.min})`,
        { code: 'INVALID_AQL_BRACKET' },
      );
    }
    if (r.sample > r.min) {
      throw createError(
        422,
        `Bracket ${r.code}: Sample size (${r.sample}) cannot exceed minimum lot size (${r.min})`,
        { code: 'INVALID_AQL_BRACKET' },
      );
    }
    if (r.cRe <= r.cAc || r.mRe <= r.mAc || r.nRe <= r.nAc) {
      throw createError(
        422,
        `Bracket ${r.code}: Reject number (Re) must be strictly greater than Accept number (Ac)`,
        { code: 'INVALID_AQL_BRACKET' },
      );
    }

    if (i > 0) {
      const prev = sorted[i - 1]!;
      if (r.min <= prev.max) {
        throw createError(
          422,
          `Bracket ${r.code} (${r.min}–${r.max}) overlaps with bracket ${prev.code} (${prev.min}–${prev.max})`,
          { code: 'OVERLAPPING_AQL_BRACKETS' },
        );
      }
    }
  }
};

export const createIqcService = (deps: { repo: IqcRepository }) => {
  const { repo } = deps;

  const ensureSeeded = async (
    orgId: string,
    membershipId?: string | null,
  ): Promise<void> => {
    const seeded = await repo.isSeeded(orgId);
    if (!seeded) {
      await repo.seedDefaults(orgId, membershipId);
    }
  };

  // --- Settings -------------------------------------------------------------

  const getSettings = async (
    orgId: string,
    membershipId?: string | null,
  ): Promise<IqcSettingsResponse> => {
    await ensureSeeded(orgId, membershipId);
    const settings = await repo.getSettings(orgId);
    if (!settings) {
      throw createError(404, 'IQC settings not found', {
        code: 'IQC_SETTINGS_NOT_FOUND',
      });
    }
    return toIqcSettingsDto(settings, settings.updatedByName);
  };

  const updateSettings = async (
    orgId: string,
    input: UpdateIqcSettingsInput,
    membershipId?: string | null,
  ): Promise<IqcSettingsResponse> => {
    await ensureSeeded(orgId, membershipId);
    const before = await repo.getSettings(orgId);
    const updated = await repo.upsertSettings(orgId, input, membershipId);

    const oldVal = before ? before.mgrApproval : !input.mgrApproval;
    if (oldVal !== input.mgrApproval) {
      await repo.insertAuditLog(orgId, {
        eventType: 'setting_updated',
        entityType: 'setting',
        entityId: 'control_settings',
        createdByMembershipId: membershipId,
        details: { mgrApproval: { before: oldVal, after: input.mgrApproval } },
        note: `QC Manager approval gate changed: ${oldVal ? 'Required' : 'Optional'} → ${input.mgrApproval ? 'Required' : 'Optional'}`,
      });
    }

    const reloaded = await repo.getSettings(orgId);
    return toIqcSettingsDto(updated, reloaded?.updatedByName);
  };

  // --- AQL Plans ------------------------------------------------------------

  const listAqlPlans = async (
    orgId: string,
    membershipId?: string | null,
  ): Promise<AqlPlanListResponse> => {
    await ensureSeeded(orgId, membershipId);
    const rows = await repo.listAqlPlans(orgId);
    return {
      items: rows.map((r) => toAqlPlanDto(r, r.createdByName, r.updatedByName)),
      total: rows.length,
    };
  };

  const getAqlPlan = async (
    orgId: string,
    id: string,
    membershipId?: string | null,
  ): Promise<AqlPlanResponse> => {
    await ensureSeeded(orgId, membershipId);
    const plan = await repo.findAqlPlanById(orgId, id);
    if (!plan) {
      throw createError(404, 'AQL sampling plan not found', {
        code: 'AQL_PLAN_NOT_FOUND',
      });
    }
    return toAqlPlanDto(plan, plan.createdByName, plan.updatedByName);
  };

  const createAqlPlan = async (
    orgId: string,
    input: CreateAqlPlanInput,
    membershipId?: string | null,
  ): Promise<AqlPlanResponse> => {
    await ensureSeeded(orgId, membershipId);
    if (input.code) {
      const existing = await repo.findAqlPlanByCode(orgId, input.code);
      if (existing) {
        throw createError(409, `AQL plan with code "${input.code}" already exists`, {
          code: 'DUPLICATE_AQL_PLAN_CODE',
        });
      }
    }

    validateBrackets(input.brackets);

    const plan = await repo.createAqlPlan(orgId, input, membershipId);
    await repo.insertAuditLog(orgId, {
      eventType: 'aql_plan_created',
      entityType: 'aql_plan',
      entityId: plan.code,
      createdByMembershipId: membershipId,
      details: { bracketsCount: input.brackets.length, level: plan.inspectionLevel },
      note: `Created AQL sampling plan ${plan.code} (${plan.name}) with ${input.brackets.length} lot brackets`,
    });

    return toAqlPlanDto(plan);
  };

  const updateAqlPlan = async (
    orgId: string,
    id: string,
    input: UpdateAqlPlanInput,
    membershipId?: string | null,
  ): Promise<AqlPlanResponse> => {
    const existing = await repo.findAqlPlanById(orgId, id);
    if (!existing) {
      throw createError(404, 'AQL sampling plan not found', {
        code: 'AQL_PLAN_NOT_FOUND',
      });
    }

    if (input.brackets) {
      validateBrackets(input.brackets);
    }

    const updated = await repo.updateAqlPlan(orgId, id, input, membershipId);
    if (!updated) {
      throw createError(404, 'AQL sampling plan not found', {
        code: 'AQL_PLAN_NOT_FOUND',
      });
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'aql_plan_updated',
      entityType: 'aql_plan',
      entityId: updated.code,
      createdByMembershipId: membershipId,
      details: {
        version: updated.version,
        bracketsUpdated: !!input.brackets,
      },
      note: `Updated AQL sampling plan ${updated.code} to revision v${updated.version}`,
    });

    const reloaded = await repo.findAqlPlanById(orgId, id);
    return toAqlPlanDto(updated, reloaded?.createdByName, reloaded?.updatedByName);
  };

  const deleteAqlPlan = async (
    orgId: string,
    id: string,
    membershipId?: string | null,
  ): Promise<void> => {
    const plan = await repo.findAqlPlanById(orgId, id);
    if (!plan) {
      throw createError(404, 'AQL sampling plan not found', {
        code: 'AQL_PLAN_NOT_FOUND',
      });
    }

    const usage = await repo.checkAqlPlanUsage(orgId, id);
    if (usage.isUsed) {
      throw createError(
        409,
        `Cannot delete AQL plan "${plan.code}" because it is referenced by: ${usage.references.join(', ')}. Please deactivate it instead.`,
        { code: 'AQL_PLAN_IN_USE', references: usage.references },
      );
    }

    await repo.deleteAqlPlan(orgId, id);
    await repo.insertAuditLog(orgId, {
      eventType: 'aql_plan_deleted',
      entityType: 'aql_plan',
      entityId: plan.code,
      createdByMembershipId: membershipId,
      note: `Deleted unreferenced AQL sampling plan ${plan.code}`,
    });
  };

  const resolveSampling = async (
    orgId: string,
    planId: string,
    lotSize: number,
  ): Promise<SamplingResolutionResponse> => {
    const plan = await repo.findAqlPlanById(orgId, planId);
    if (!plan) {
      throw createError(404, 'AQL sampling plan not found', {
        code: 'AQL_PLAN_NOT_FOUND',
      });
    }

    const brackets = (plan.brackets as AqlBracket[]) || [];
    const matched = brackets.find((b) => lotSize >= b.min && lotSize <= b.max);

    if (!matched) {
      // Fallback: If lot size exceeds top bracket, pick highest; if below smallest, pick lowest
      const sorted = [...brackets].sort((a, b) => a.min - b.min);
      const fallback =
        lotSize < (sorted[0]?.min ?? 2) ? sorted[0] : sorted[sorted.length - 1];

      if (!fallback) {
        throw createError(
          422,
          `No sampling bracket found for lot size ${lotSize} in plan ${plan.code}`,
          { code: 'AQL_BRACKET_NOT_FOUND' },
        );
      }

      return {
        planId: plan.id,
        planCode: plan.code,
        lotSize,
        sampleCodeLetter: fallback.code,
        sampleSize: Math.min(fallback.sample, lotSize),
        criticalAc: fallback.cAc,
        criticalRe: fallback.cRe,
        majorAc: fallback.mAc,
        majorRe: fallback.mRe,
        minorAc: fallback.nAc,
        minorRe: fallback.nRe,
      };
    }

    return {
      planId: plan.id,
      planCode: plan.code,
      lotSize,
      sampleCodeLetter: matched.code,
      sampleSize: Math.min(matched.sample, lotSize),
      criticalAc: matched.cAc,
      criticalRe: matched.cRe,
      majorAc: matched.mAc,
      majorRe: matched.mRe,
      minorAc: matched.nAc,
      minorRe: matched.nRe,
    };
  };

  // --- Checklists -----------------------------------------------------------

  const listChecklists = async (
    orgId: string,
    filters?: ListChecklistsQuery,
    membershipId?: string | null,
  ): Promise<ChecklistListResponse> => {
    await ensureSeeded(orgId, membershipId);
    const rows = await repo.listChecklists(orgId, filters);
    return {
      items: rows.map((r) =>
        toChecklistDto(r, r.publishedByName, r.aqlPlanCode, r.aqlPlanName),
      ),
      total: rows.length,
    };
  };

  const getChecklist = async (
    orgId: string,
    id: string,
    membershipId?: string | null,
  ): Promise<ChecklistResponse> => {
    await ensureSeeded(orgId, membershipId);
    const checklist = await repo.findChecklistById(orgId, id);
    if (!checklist) {
      throw createError(404, 'Checklist not found', {
        code: 'CHECKLIST_NOT_FOUND',
      });
    }
    return toChecklistDto(
      checklist,
      checklist.publishedByName,
      checklist.aqlPlanCode,
      checklist.aqlPlanName,
    );
  };

  const createChecklist = async (
    orgId: string,
    input: CreateChecklistInput,
    membershipId?: string | null,
  ): Promise<ChecklistResponse> => {
    await ensureSeeded(orgId, membershipId);

    if (input.inspectionMethod === 'sample_based') {
      if (!input.aqlPlanId) {
        throw createError(
          422,
          'AQL sampling plan is required for sample-based inspection',
          {
            code: 'AQL_PLAN_REQUIRED',
          },
        );
      }
      const plan = await repo.findAqlPlanById(orgId, input.aqlPlanId);
      if (!plan || !plan.isActive) {
        throw createError(422, 'Selected AQL plan does not exist or is inactive', {
          code: 'INVALID_AQL_PLAN',
        });
      }
    } else {
      input.aqlPlanId = null;
    }

    const code =
      input.code ?? (await repo.allocateChecklistCode(orgId, input.materialKind));
    const latest = await repo.findLatestChecklistByCode(orgId, code);
    const version = latest ? latest.version + 1 : 1;
    const versionCode = `${code} v${version}`;

    const items: ChecklistItem[] = input.items.map((it, idx) => ({
      ...it,
      id: it.id || `CLI-${String(idx + 1).padStart(2, '0')}`,
    }));

    const checklist = await repo.createChecklist(
      orgId,
      {
        ...input,
        code,
        items,
        version,
        versionCode,
      },
      membershipId,
    );

    await repo.insertAuditLog(orgId, {
      eventType: 'checklist_published',
      entityType: 'checklist',
      entityId: checklist.versionCode,
      createdByMembershipId: membershipId,
      details: {
        materialKind: checklist.materialKind,
        inspectionMethod: checklist.inspectionMethod,
        itemCount: checklist.itemCount,
        version: checklist.version,
      },
      note: `Published checklist version ${checklist.versionCode} (${checklist.name}) with ${checklist.itemCount} parameters`,
    });

    const full = await repo.findChecklistById(orgId, checklist.id);
    return toChecklistDto(
      checklist,
      full?.publishedByName,
      full?.aqlPlanCode,
      full?.aqlPlanName,
    );
  };

  const updateChecklist = async (
    orgId: string,
    id: string,
    input: UpdateChecklistInput,
    membershipId?: string | null,
  ): Promise<ChecklistResponse> => {
    const existing = await repo.findChecklistById(orgId, id);
    if (!existing) {
      throw createError(404, 'Checklist not found', {
        code: 'CHECKLIST_NOT_FOUND',
      });
    }

    if (input.inspectionMethod === 'sample_based' && input.aqlPlanId) {
      const plan = await repo.findAqlPlanById(orgId, input.aqlPlanId);
      if (!plan || !plan.isActive) {
        throw createError(422, 'Selected AQL plan does not exist or is inactive', {
          code: 'INVALID_AQL_PLAN',
        });
      }
    } else if (input.inspectionMethod === '100_percent') {
      input.aqlPlanId = null;
    }

    const items: ChecklistItem[] | undefined = input.items
      ? input.items.map((it, idx) => ({
          ...it,
          id: it.id || `CLI-${String(idx + 1).padStart(2, '0')}`,
        }))
      : undefined;

    const updated = await repo.updateChecklist(orgId, id, {
      ...input,
      items,
    });
    if (!updated) {
      throw createError(404, 'Checklist not found', {
        code: 'CHECKLIST_NOT_FOUND',
      });
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'checklist_updated',
      entityType: 'checklist',
      entityId: updated.versionCode,
      createdByMembershipId: membershipId,
      details: {
        itemCount: updated.itemCount,
        isActive: updated.isActive,
      },
      note: `Updated checklist ${updated.versionCode}`,
    });

    const reloaded = await repo.findChecklistById(orgId, id);
    return toChecklistDto(
      updated,
      reloaded?.publishedByName,
      reloaded?.aqlPlanCode,
      reloaded?.aqlPlanName,
    );
  };

  const deleteChecklist = async (
    orgId: string,
    id: string,
    membershipId?: string | null,
  ): Promise<void> => {
    const checklist = await repo.findChecklistById(orgId, id);
    if (!checklist) {
      throw createError(404, 'Checklist not found', {
        code: 'CHECKLIST_NOT_FOUND',
      });
    }

    const usage = await repo.checkChecklistUsage(orgId, id);
    if (usage.isUsed) {
      throw createError(
        409,
        `Cannot delete checklist "${checklist.versionCode}" because it is referenced by: ${usage.references.join(', ')}. Please deactivate it instead.`,
        { code: 'CHECKLIST_IN_USE', references: usage.references },
      );
    }

    await repo.deleteChecklist(orgId, id);
    await repo.insertAuditLog(orgId, {
      eventType: 'checklist_deleted',
      entityType: 'checklist',
      entityId: checklist.versionCode,
      createdByMembershipId: membershipId,
      note: `Deleted unreferenced checklist ${checklist.versionCode}`,
    });
  };

  const publishChecklist = async (
    orgId: string,
    id: string,
    membershipId?: string | null,
  ): Promise<ChecklistResponse> => {
    const existing = await repo.findChecklistById(orgId, id);
    if (!existing) {
      throw createError(404, 'Checklist not found', {
        code: 'CHECKLIST_NOT_FOUND',
      });
    }

    const updated = await repo.updateChecklist(orgId, id, {
      isActive: true,
      publishedByMembershipId: membershipId,
    });

    if (!updated) {
      throw createError(404, 'Checklist not found', {
        code: 'CHECKLIST_NOT_FOUND',
      });
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'checklist_published',
      entityType: 'checklist',
      entityId: updated.versionCode,
      createdByMembershipId: membershipId,
      details: {
        materialKind: updated.materialKind,
        inspectionMethod: updated.inspectionMethod,
        itemCount: updated.itemCount,
        version: updated.version,
      },
      note: `Published checklist ${updated.versionCode} (${updated.name})`,
    });

    const full = await repo.findChecklistById(orgId, updated.id);
    return toChecklistDto(
      updated,
      full?.publishedByName,
      full?.aqlPlanCode,
      full?.aqlPlanName,
    );
  };

  // --- Failure Reasons ------------------------------------------------------

  const listFailureReasons = async (
    orgId: string,
    filters?: ListFailureReasonsQuery,
    membershipId?: string | null,
  ): Promise<FailureReasonListResponse> => {
    await ensureSeeded(orgId, membershipId);
    const rows = await repo.listFailureReasons(orgId, filters);
    return {
      items: rows.map(toFailureReasonDto),
      total: rows.length,
    };
  };

  const createFailureReason = async (
    orgId: string,
    input: CreateFailureReasonInput,
    membershipId?: string | null,
  ): Promise<FailureReasonResponse> => {
    await ensureSeeded(orgId, membershipId);

    if (input.code) {
      const existing = await repo.findFailureReasonByCode(orgId, input.code);
      if (existing) {
        throw createError(
          409,
          `Failure reason with code "${input.code}" already exists`,
          {
            code: 'DUPLICATE_FAILURE_REASON_CODE',
          },
        );
      }
    }

    const row = await repo.createFailureReason(orgId, input);
    await repo.insertAuditLog(orgId, {
      eventType: 'failure_reason_created',
      entityType: 'failure_reason',
      entityId: row.code,
      createdByMembershipId: membershipId,
      details: { materialKind: row.materialKind, severityClass: row.severityClass },
      note: `Created failure reason ${row.code} (${row.reason})`,
    });

    return toFailureReasonDto(row);
  };

  const updateFailureReason = async (
    orgId: string,
    id: string,
    input: UpdateFailureReasonInput,
    membershipId?: string | null,
  ): Promise<FailureReasonResponse> => {
    const existing = await repo.findFailureReasonById(orgId, id);
    if (!existing) {
      throw createError(404, 'Failure reason not found', {
        code: 'FAILURE_REASON_NOT_FOUND',
      });
    }

    const updated = await repo.updateFailureReason(orgId, id, input);
    if (!updated) {
      throw createError(404, 'Failure reason not found', {
        code: 'FAILURE_REASON_NOT_FOUND',
      });
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'failure_reason_updated',
      entityType: 'failure_reason',
      entityId: updated.code,
      createdByMembershipId: membershipId,
      note: `Updated failure reason ${updated.code}`,
    });

    return toFailureReasonDto(updated);
  };

  const toggleFailureReasonActive = async (
    orgId: string,
    id: string,
    membershipId?: string | null,
  ): Promise<FailureReasonResponse> => {
    const existing = await repo.findFailureReasonById(orgId, id);
    if (!existing) {
      throw createError(404, 'Failure reason not found', {
        code: 'FAILURE_REASON_NOT_FOUND',
      });
    }

    const nextActive = !existing.isActive;
    const updated = await repo.updateFailureReason(orgId, id, {
      isActive: nextActive,
    });

    await repo.insertAuditLog(orgId, {
      eventType: nextActive ? 'failure_reason_reactivated' : 'failure_reason_deactivated',
      entityType: 'failure_reason',
      entityId: existing.code,
      createdByMembershipId: membershipId,
      note: `Failure reason ${existing.code} set to ${nextActive ? 'Active' : 'Inactive'}`,
    });

    return toFailureReasonDto(updated!);
  };

  const deleteFailureReason = async (
    orgId: string,
    id: string,
    membershipId?: string | null,
  ): Promise<void> => {
    const reason = await repo.findFailureReasonById(orgId, id);
    if (!reason) {
      throw createError(404, 'Failure reason not found', {
        code: 'FAILURE_REASON_NOT_FOUND',
      });
    }

    await repo.deleteFailureReason(orgId, id);
    await repo.insertAuditLog(orgId, {
      eventType: 'failure_reason_deleted',
      entityType: 'failure_reason',
      entityId: reason.code,
      createdByMembershipId: membershipId,
      note: `Deleted failure reason ${reason.code}`,
    });
  };

  // --- Audit Logs -----------------------------------------------------------

  const listAuditLogs = async (
    orgId: string,
    query: ListIqcAuditLogsQuery,
  ): Promise<IqcAuditLogListResponse> => {
    const { rows, total } = await repo.listAuditLogs(orgId, query);
    return {
      items: rows.map((r) => toIqcAuditLogDto(r, r.actorName)),
      total,
    };
  };

  // --- IQC Tasks & Bench Execution (Phase 2) ---------------------------------

  const listTasks = async (
    orgId: string,
    query: ListIqcTasksQuery,
  ): Promise<IqcTaskListResponse> => {
    await ensureSeeded(orgId);
    const { rows, total } = await repo.listTasks(orgId, {
      status: query.status,
      grnId: query.grnId,
      mpn: query.mpn,
      search: query.search,
      limit: query.limit,
      offset: query.offset,
    });
    return {
      items: rows.map(toIqcTaskListItemDto),
      total,
    };
  };

  const getTasksSummary = async (orgId: string): Promise<IqcTasksSummaryResponse> => {
    await ensureSeeded(orgId);
    return repo.getTasksSummary(orgId);
  };

  const getTaskTimeline = async (
    orgId: string,
    taskId: string,
  ): Promise<IqcTaskTimelineResponse> => {
    const task = await repo.findTaskById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    const auditLogs = await repo.listAuditLogs(orgId, {
      entityId: task.taskNumber,
      limit: 100,
      offset: 0,
    });

    const formatTitle = (eventType: string): string => {
      switch (eventType) {
        case 'task_generated':
          return 'Task Generated from GRN';
        case 'task_assigned':
          return 'Assigned to Inspector';
        case 'task_started':
          return 'Physical Inspection Started';
        case 'task_submitted':
          return 'Inspection Results Submitted';
        case 'task_approved':
          return 'QC Manager Electronic Sign-Off';
        case 'task_rejected':
          return 'Inspection Lot Rejected (Quarantine)';
        case 'reinspection_requested':
          return 'Re-Inspection Directive Issued';
        default:
          return eventType.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      }
    };

    const timeline: IqcTimelineItem[] = auditLogs.rows.map((log) => ({
      id: log.id,
      eventType: log.eventType,
      title: formatTitle(log.eventType),
      note: log.note,
      actorName: log.actorName,
      createdAt: log.createdAt.toISOString(),
      details: (log.details as Record<string, unknown>) || null,
    }));

    if (timeline.length === 0) {
      timeline.push({
        id: task.id,
        eventType: 'task_generated',
        title: 'Task Generated from GRN',
        note: `Lot created from GRN line for ${task.receivedQty} pcs`,
        actorName: 'System Automation',
        createdAt: task.createdAt.toISOString(),
        details: null,
      });

      if (task.assignedInspectorName) {
        timeline.push({
          id: `${task.id}-assigned`,
          eventType: 'task_assigned',
          title: 'Assigned to Inspector',
          note: `Assigned to ${task.assignedInspectorName}${task.dueDate ? ` (Due: ${new Date(task.dueDate).toLocaleDateString()})` : ''}`,
          actorName: 'Quality Manager',
          createdAt: task.createdAt.toISOString(),
          details: null,
        });
      }

      if (task.inspectedAt) {
        timeline.push({
          id: `${task.id}-submitted`,
          eventType: 'task_submitted',
          title: 'Inspection Results Submitted',
          note: `Inspected ${task.inspectedQty} pcs: ${task.passedQty} passed, ${task.failedQty} failed`,
          actorName: task.inspectedByName || 'Inspector',
          createdAt: task.inspectedAt.toISOString(),
          details: null,
        });
      }

      if (task.managerApprovedAt) {
        timeline.push({
          id: `${task.id}-approval`,
          eventType: task.status === 'approved' ? 'task_approved' : 'task_rejected',
          title:
            task.status === 'approved'
              ? 'QC Manager Electronic Sign-Off'
              : 'Inspection Lot Rejected',
          note:
            task.managerNotes ||
            (task.status === 'approved'
              ? 'Approved and released to available inventory'
              : 'Quarantined'),
          actorName: task.managerApprovedByName || 'QC Manager',
          createdAt: task.managerApprovedAt.toISOString(),
          details: null,
        });
      }
    }

    return {
      taskId: task.id,
      taskNumber: task.taskNumber,
      timeline,
    };
  };

  const getTask = async (orgId: string, taskId: string): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }
    const timelineData = await getTaskTimeline(orgId, taskId);
    return toIqcTaskDto(task, timelineData.timeline);
  };

  const assignTask = async (
    orgId: string,
    taskId: string,
    input: AssignTaskInput,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskRowById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    const updated = await repo.updateTask(orgId, taskId, {
      assignedInspectorMembershipId: input.assignedInspectorMembershipId,
      dueDate: input.dueDate ? new Date(input.dueDate) : null,
    });

    if (!updated) {
      throw createError(500, 'Failed to assign IQC task');
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'task_assigned',
      entityType: 'task',
      entityId: task.taskNumber,
      createdByMembershipId: membershipId,
      details: {
        assignedInspectorMembershipId: input.assignedInspectorMembershipId,
        dueDate: input.dueDate,
      },
      note: `Assigned task ${task.taskNumber} to operator`,
    });

    const refreshed = await repo.findTaskById(orgId, taskId);
    return toIqcTaskDto(refreshed!);
  };

  const updateTaskSample = async (
    orgId: string,
    taskId: string,
    input: UpdateTaskSampleInput,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskRowById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    if (
      (task.status !== 'awaiting_iqc' && task.status !== 'reinspection_requested') ||
      task.inspectedQty > 0
    ) {
      throw createError(
        409,
        `Sample parameters can only be edited before physical inspection starts (current status: ${task.status})`,
        { code: 'INSPECTION_ALREADY_STARTED' },
      );
    }

    const taskWithDetails = await repo.findTaskById(orgId, taskId);
    if (!taskWithDetails) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    const lotInspectionQty =
      taskWithDetails.acceptedQty !== null && taskWithDetails.acceptedQty !== undefined
        ? taskWithDetails.acceptedQty
        : taskWithDetails.receivedQty;

    let inspectionMethod = input.inspectionMethod ?? task.inspectionMethod;
    let aqlPlanId = input.aqlPlanId !== undefined ? input.aqlPlanId : task.aqlPlanId;
    let sampleSize: number | null = task.sampleSize;
    let requiredInspQty: number = task.requiredInspQty;

    if (inspectionMethod === '100_percent') {
      sampleSize = lotInspectionQty;
      requiredInspQty = lotInspectionQty;
      aqlPlanId = null;
    } else if (inspectionMethod === 'custom_sample') {
      if (!input.sampleSize && !input.requiredInspQty) {
        throw createError(422, 'Sample size is required for custom sampling', {
          code: 'SAMPLE_SIZE_REQUIRED',
        });
      }
      const chosenSize = input.sampleSize ?? input.requiredInspQty!;
      if (chosenSize > lotInspectionQty) {
        throw createError(
          422,
          `Sample size (${chosenSize}) cannot exceed lot quantity (${lotInspectionQty})`,
          { code: 'SAMPLE_SIZE_EXCEEDS_LOT' },
        );
      }
      sampleSize = chosenSize;
      requiredInspQty = chosenSize;
    } else {
      inspectionMethod = 'sample_based';
      if (input.sampleSize && input.sampleSize > 0) {
        if (input.sampleSize > lotInspectionQty) {
          throw createError(
            422,
            `Sample size (${input.sampleSize}) cannot exceed lot quantity (${lotInspectionQty})`,
            { code: 'SAMPLE_SIZE_EXCEEDS_LOT' },
          );
        }
        sampleSize = input.sampleSize;
        requiredInspQty = sampleSize;
      } else if (aqlPlanId) {
        const plan = await repo.findAqlPlanById(orgId, aqlPlanId);
        if (plan && Array.isArray(plan.brackets)) {
          const brackets = plan.brackets as AqlBracket[];
          const matched =
            brackets.find(
              (b) => lotInspectionQty >= b.min && lotInspectionQty <= b.max,
            ) || brackets[brackets.length - 1];
          if (matched) {
            sampleSize = Math.min(matched.sample, lotInspectionQty);
            requiredInspQty = sampleSize;
          }
        }
      } else {
        throw createError(
          422,
          'AQL sampling plan or sample size is required for sample-based inspection',
          { code: 'AQL_PLAN_REQUIRED' },
        );
      }
    }

    const updated = await repo.updateTask(orgId, taskId, {
      inspectionMethod,
      aqlPlanId,
      sampleSize,
      requiredInspQty,
    });

    if (!updated) {
      throw createError(500, 'Failed to update IQC task sample configuration');
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'sample_updated',
      entityType: 'task',
      entityId: task.taskNumber,
      createdByMembershipId: membershipId,
      details: {
        previousMethod: task.inspectionMethod,
        newMethod: inspectionMethod,
        previousSampleSize: task.sampleSize,
        newSampleSize: sampleSize,
        previousRequiredInspQty: task.requiredInspQty,
        newRequiredInspQty: requiredInspQty,
        aqlPlanId,
        notes: input.notes,
      },
      note: `Sampling method updated to ${inspectionMethod} (${requiredInspQty} pcs required) before inspection start.`,
    });

    const refreshed = await repo.findTaskById(orgId, taskId);
    return toIqcTaskDto(refreshed!);
  };

  const startTask = async (
    orgId: string,
    taskId: string,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskRowById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    if (task.status !== 'awaiting_iqc' && task.status !== 'reinspection_requested') {
      throw createError(
        409,
        `Task is currently in '${task.status}' status and cannot be started`,
        { code: 'INVALID_TASK_STATUS' },
      );
    }

    const updated = await repo.updateTask(orgId, taskId, {
      status: 'in_progress',
      inspectedByMembershipId: membershipId,
    });

    if (!updated) {
      throw createError(500, 'Failed to start IQC task');
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'task_started',
      entityType: 'task',
      entityId: task.taskNumber,
      createdByMembershipId: membershipId,
      note: `Operator started inspection on ${task.taskNumber}`,
    });

    const refreshed = await repo.findTaskById(orgId, taskId);
    return toIqcTaskDto(refreshed!);
  };

  const submitInspection = async (
    orgId: string,
    taskId: string,
    input: SubmitInspectionInput,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const taskWithDetails = await repo.findTaskById(orgId, taskId);
    if (!taskWithDetails) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    if (
      taskWithDetails.status !== 'awaiting_iqc' &&
      taskWithDetails.status !== 'in_progress' &&
      taskWithDetails.status !== 'reinspection_requested'
    ) {
      throw createError(
        409,
        `Cannot submit inspection: task is already in '${taskWithDetails.status}' status`,
        { code: 'TASK_ALREADY_SUBMITTED' },
      );
    }

    const lotInspectionQty =
      taskWithDetails.acceptedQty !== null && taskWithDetails.acceptedQty !== undefined
        ? taskWithDetails.acceptedQty
        : taskWithDetails.receivedQty;

    if (input.inspectedQty > lotInspectionQty) {
      throw createError(
        422,
        `Inspected quantity (${input.inspectedQty}) cannot exceed total lot quantity (${lotInspectionQty})`,
        { code: 'INSPECTED_QTY_EXCEEDS_LOT' },
      );
    }

    if (input.passedQty + input.failedQty !== input.inspectedQty) {
      throw createError(
        422,
        `Passed quantity (${input.passedQty}) + Failed quantity (${input.failedQty}) must equal Inspected quantity (${input.inspectedQty})`,
        { code: 'INVALID_QUANTITY_SPLIT' },
      );
    }

    // One list: `attachments` is the older field. Deduping by documentId so a client that
    // still sends the same files on both keys cannot store the lot photo four times.
    const seenPhotoIds = new Set<string>();
    const componentPhotos = [
      ...(input.componentPhotos ?? []),
      ...(input.attachments ?? []),
    ].filter((photo) => {
      if (!photo.documentId || seenPhotoIds.has(photo.documentId)) return false;
      seenPhotoIds.add(photo.documentId);
      return true;
    });
    const paramPhotosCount = input.parameterResults.reduce(
      (acc, p) =>
        acc +
        (p.photos?.length ?? 0) +
        (p.attachments?.length ?? 0) +
        (p.photoUrl?.trim() ? 1 : 0) +
        (p.documentId ? 1 : 0) +
        (p.attachment?.documentId ? 1 : 0),
      0,
    );
    const defectPhotosCount = input.defectSummary.reduce(
      (acc, d) =>
        acc +
        (d.photos?.length ?? 0) +
        (d.attachments?.length ?? 0) +
        (d.photoUrl?.trim() ? 1 : 0) +
        (d.documentId ? 1 : 0) +
        (d.attachment?.documentId ? 1 : 0),
      0,
    );

    const totalPhotos = componentPhotos.length + paramPhotosCount + defectPhotosCount;

    if (totalPhotos === 0) {
      throw createError(
        422,
        'Component inspection photo required: inspector must upload at least one physical component or packaging photo before submitting inspection',
        { code: 'EVIDENCE_PHOTO_REQUIRED' },
      );
    }

    const finalParameterResults: unknown[] = [...input.parameterResults];
    if (componentPhotos.length > 0) {
      finalParameterResults.unshift({
        parameterId: 'COMPONENT_INSPECTION_PHOTO',
        name: 'Component & Physical Packaging Inspection Photos',
        status: 'pass',
        photos: componentPhotos,
      });
    }

    const settings = await repo.getSettings(orgId);
    const hasDefects = input.failedQty > 0;

    let targetStatus = 'pending_approval';
    let qualityHold = true;

    // If clean pass (no defects) and organization does NOT require manager sign-off:
    if (!hasDefects && !settings?.mgrApproval) {
      targetStatus = 'approved';
      qualityHold = false;
    }

    const updated = await repo.updateTask(orgId, taskId, {
      status: targetStatus,
      qualityHold,
      inspectedQty: input.inspectedQty,
      passedQty: input.passedQty,
      failedQty: input.failedQty,
      parameterResults: finalParameterResults,
      defectSummary: input.defectSummary,
      inspectedByMembershipId: membershipId,
      inspectedAt: new Date(),
    });

    if (!updated) {
      throw createError(500, 'Failed to submit inspection');
    }

    // If auto-approved (mgrApproval: false and clean pass), post stock immediately inside transaction
    if (targetStatus === 'approved') {
      await repo.executeReleaseTransaction(
        orgId,
        taskId,
        {
          ...taskWithDetails,
          passedQty: input.passedQty,
          failedQty: input.failedQty,
          inspectedQty: input.inspectedQty,
        },
        {
          status: targetStatus,
          qualityHold: false,
        },
        membershipId,
      );
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'task_submitted',
      entityType: 'task',
      entityId: taskWithDetails.taskNumber,
      createdByMembershipId: membershipId,
      details: {
        inspectedQty: input.inspectedQty,
        passedQty: input.passedQty,
        failedQty: input.failedQty,
        defectsLogged: input.defectSummary.length,
        resultingStatus: targetStatus,
      },
      note: `Inspection submitted for ${taskWithDetails.taskNumber}: ${input.passedQty} passed, ${input.failedQty} failed`,
    });

    const refreshed = await repo.findTaskById(orgId, taskId);
    return toIqcTaskDto(refreshed!);
  };

  const approveTask = async (
    orgId: string,
    taskId: string,
    input: ApproveTaskInput,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskRowById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    if (task.status === 'approved') {
      throw createError(409, 'Task has already been approved', {
        code: 'TASK_ALREADY_APPROVED',
      });
    }

    if (task.status !== 'pending_approval' && task.status !== 'in_progress') {
      throw createError(
        409,
        `Only tasks in pending_approval can be approved (current: ${task.status})`,
        { code: 'INVALID_TASK_STATUS' },
      );
    }

    const taskWithDetails = await repo.findTaskById(orgId, taskId);
    if (!taskWithDetails) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    const updated = await repo.executeReleaseTransaction(
      orgId,
      taskId,
      taskWithDetails,
      {
        status: 'approved',
        qualityHold: false,
        managerApprovedByMembershipId: membershipId,
        managerApprovedAt: new Date(),
        managerNotes: input.notes ?? null,
      },
      membershipId,
    );

    if (!updated) {
      throw createError(500, 'Failed to approve IQC task');
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'task_approved',
      entityType: 'task',
      entityId: task.taskNumber,
      createdByMembershipId: membershipId,
      details: {
        passedQty: task.passedQty,
        releasedToStock: true,
        notes: input.notes,
      },
      note: `QC Manager signed off and approved ${task.taskNumber}. Released to usable inventory stock.`,
    });

    const refreshed = await repo.findTaskById(orgId, taskId);
    return toIqcTaskDto(refreshed!);
  };

  const rejectTask = async (
    orgId: string,
    taskId: string,
    input: RejectTaskInput,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskRowById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    if (task.status === 'rejected') {
      throw createError(409, 'Task has already been rejected', {
        code: 'TASK_ALREADY_REJECTED',
      });
    }

    const updated = await repo.updateTask(orgId, taskId, {
      status: 'rejected',
      qualityHold: true,
      managerApprovedByMembershipId: membershipId,
      managerApprovedAt: new Date(),
      managerNotes: `REJECTED: ${input.reason}${input.notes ? ` - ${input.notes}` : ''}`,
    });

    if (!updated) {
      throw createError(500, 'Failed to reject IQC task');
    }

    const refreshed = await repo.findTaskById(orgId, taskId);
    if (refreshed) {
      await repo.updateGrnLineVerdict(
        orgId,
        refreshed.grnLineId,
        0,
        refreshed.receivedQty,
      );
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'task_rejected',
      entityType: 'task',
      entityId: task.taskNumber,
      createdByMembershipId: membershipId,
      details: {
        reason: input.reason,
        notes: input.notes,
        heldInQuarantine: true,
      },
      note: `QC Manager rejected ${task.taskNumber}: ${input.reason}. Material quarantined for RTV.`,
    });

    return toIqcTaskDto(refreshed!);
  };

  const requestReinspection = async (
    orgId: string,
    taskId: string,
    input: RequestReinspectionInput,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskRowById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    const historyEntry = {
      run: task.reinspectionCount + 1,
      directive: input.directive,
      requestedAt: new Date().toISOString(),
      requestedByMembershipId: membershipId,
      priorInspectedQty: task.inspectedQty,
      priorPassedQty: task.passedQty,
      priorFailedQty: task.failedQty,
      priorParameterResults: task.parameterResults,
      priorDefectSummary: task.defectSummary,
    };

    const priorHistory = Array.isArray(task.reinspectionHistory)
      ? task.reinspectionHistory
      : [];

    const updated = await repo.updateTask(orgId, taskId, {
      status: 'reinspection_requested',
      qualityHold: true,
      reinspectionCount: task.reinspectionCount + 1,
      reinspectionDirective: input.directive,
      reinspectionHistory: [...priorHistory, historyEntry],
      inspectedQty: 0,
      passedQty: 0,
      failedQty: 0,
    });

    if (!updated) {
      throw createError(500, 'Failed to request re-inspection');
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'task_reinspection_requested',
      entityType: 'task',
      entityId: task.taskNumber,
      createdByMembershipId: membershipId,
      details: {
        directive: input.directive,
        reinspectionCount: task.reinspectionCount + 1,
      },
      note: `QC Manager requested re-inspection for ${task.taskNumber}: ${input.directive}`,
    });

    const refreshed = await repo.findTaskById(orgId, taskId);
    return toIqcTaskDto(refreshed!);
  };

  const generateTasksFromGrn = async (
    orgId: string,
    grnId: string,
    membershipId?: string,
  ): Promise<IqcTaskListResponse> => {
    await ensureSeeded(orgId, membershipId);
    const lines = await repo.findGrnLinesForTaskCreation(orgId, grnId);
    if (lines.length === 0) {
      throw createError(404, 'No lines found on this GRN', {
        code: 'GRN_LINES_NOT_FOUND',
      });
    }

    const checklistCache = new Map<MaterialKind, IqcChecklistRow | null>();
    const aqlPlanCache = new Map<string, IqcAqlPlanRow | null>();

    for (const line of lines) {
      const existing = await repo.findTaskByGrnLineId(orgId, line.grnLineId);

      // Inspect ONLY accepted quantities if judged. If unjudged (null), fallback to receivedQty.
      const lotInspectionQty =
        line.acceptedQty !== null && line.acceptedQty !== undefined
          ? line.acceptedQty
          : line.receivedQty;

      // If nothing accepted to inspect (e.g. acceptedQty === 0 because all rejected):
      if (lotInspectionQty <= 0) {
        if (existing && existing.status === 'awaiting_iqc') {
          await repo.deleteTask(orgId, existing.id);
        }
        continue;
      }

      const materialKind = (line.materialKind as MaterialKind) || 'component';
      let checklist = checklistCache.get(materialKind);
      if (checklist === undefined) {
        checklist = await repo.findDefaultChecklistForKind(orgId, materialKind);
        checklistCache.set(materialKind, checklist);
      }
      if (!checklist) {
        throw createError(
          422,
          `No active checklist found for material kind '${materialKind}'`,
          { code: 'CHECKLIST_NOT_FOUND' },
        );
      }

      const is100Percent = checklist.inspectionMethod === '100_percent';
      let sampleSize: number | null = null;
      let requiredInspQty = lotInspectionQty;

      if (!is100Percent) {
        let aqlPlan: IqcAqlPlanRow | null = null;
        if (checklist.aqlPlanId) {
          if (aqlPlanCache.has(checklist.aqlPlanId)) {
            aqlPlan = aqlPlanCache.get(checklist.aqlPlanId)!;
          } else {
            aqlPlan = (await repo.findAqlPlanById(orgId, checklist.aqlPlanId)) ?? null;
            aqlPlanCache.set(checklist.aqlPlanId, aqlPlan);
          }
        }
        if (!aqlPlan) {
          const defaultPlans = await repo.listAqlPlans(orgId);
          aqlPlan = defaultPlans[0] ?? null;
        }

        if (aqlPlan && Array.isArray(aqlPlan.brackets)) {
          const brackets = aqlPlan.brackets as AqlBracket[];
          const matched =
            brackets.find(
              (b) => lotInspectionQty >= b.min && lotInspectionQty <= b.max,
            ) || brackets[brackets.length - 1];
          if (matched) {
            sampleSize = Math.min(matched.sample, lotInspectionQty);
            requiredInspQty = sampleSize;
          }
        }
      }

      if (existing) {
        // If task already exists and is still awaiting inspection, synchronize sample size
        // and required inspection quantity with the accepted carton quantity.
        if (
          existing.status === 'awaiting_iqc' &&
          existing.inspectionMethod !== 'custom_sample'
        ) {
          if (
            existing.sampleSize !== sampleSize ||
            existing.requiredInspQty !== requiredInspQty
          ) {
            await repo.updateTask(orgId, existing.id, {
              sampleSize,
              requiredInspQty,
            });
          }
        }
        continue;
      }

      const taskNumber = await repo.allocateTaskNumber(orgId);
      const newTask = await repo.createTask({
        orgId,
        taskNumber,
        grnLineId: line.grnLineId,
        checklistId: checklist.id,
        aqlPlanId: checklist.aqlPlanId,
        inspectionMethod: checklist.inspectionMethod,
        sampleSize,
        requiredInspQty,
        status: 'awaiting_iqc',
        qualityHold: true,
      });

      await repo.insertAuditLog(orgId, {
        eventType: 'task_created',
        entityType: 'task',
        entityId: newTask.taskNumber,
        createdByMembershipId: membershipId ?? null,
        details: {
          grnId,
          grnLineId: line.grnLineId,
          mpn: line.mpn,
          receivedQty: line.receivedQty,
          acceptedQty: line.acceptedQty,
          lotInspectionQty,
          requiredInspQty,
          inspectionMethod: checklist.inspectionMethod,
        },
        note: `Created IQC task ${newTask.taskNumber} for MPN ${line.mpn} (Lot: ${line.lotNumber ?? 'N/A'}, Accepted: ${lotInspectionQty} pcs)`,
      });
    }

    // Return all tasks for this GRN in one single batch query with joined details
    const allGrnTasks = await repo.listTasks(orgId, {
      grnId,
      limit: 500,
      offset: 0,
    });

    return {
      items: allGrnTasks.rows.map(toIqcTaskListItemDto),
      total: allGrnTasks.total,
    };
  };

  return {
    getSettings,
    updateSettings,
    listAqlPlans,
    getAqlPlan,
    createAqlPlan,
    updateAqlPlan,
    deleteAqlPlan,
    resolveSampling,
    listChecklists,
    getChecklist,
    createChecklist,
    updateChecklist,
    publishChecklist,
    deleteChecklist,
    listFailureReasons,
    createFailureReason,
    updateFailureReason,
    toggleFailureReasonActive,
    deleteFailureReason,
    listAuditLogs,
    listTasks,
    getTasksSummary,
    getTask,
    getTaskTimeline,
    assignTask,
    updateTaskSample,
    startTask,
    submitInspection,
    approveTask,
    rejectTask,
    requestReinspection,
    generateTasksFromGrn,
  };
};

export type IqcService = ReturnType<typeof createIqcService>;
