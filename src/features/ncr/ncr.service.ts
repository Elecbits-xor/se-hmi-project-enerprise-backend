import createError from 'http-errors';
import type { NewNcrRow } from '../../db/schema/ncr.js';
import { toEligibleIqcTaskDto, toNcrDto } from './ncr.dto.js';
import type { IqcTaskForNcr, NcrRepository } from './ncr.repository.js';
import type {
  ApproveDispositionInput,
  CreateNcrInput,
  EligibleIqcTaskListResponse,
  ListEligibleIqcTasksQuery,
  ListNcrsQuery,
  NcrListResponse,
  NcrResponse,
  NcrSummaryResponse,
  NcrSeverity,
  UpdateNcrInput,
} from './ncr.schema.js';

/**
 * What the inspection itself says the report should read, before anyone edits it.
 *
 * Pure so the picker can show the same text the create call would write: the dropdown previews a
 * draft, and submitting without touching it produces exactly that draft rather than something the
 * server recomputed differently.
 */
export const draftNcrFromTask = (
  task: IqcTaskForNcr,
): { severity: NcrSeverity; description: string } => {
  const defects = Array.isArray(task.defectSummary)
    ? (task.defectSummary as Record<string, unknown>[])
    : [];
  const parameters = Array.isArray(task.parameterResults)
    ? (task.parameterResults as Record<string, unknown>[])
    : [];

  let description = '';

  if (defects.length > 0) {
    description = defects
      .map((d) => {
        // `reason` / `failureReasonCode` are the retired defect-catalog shape. Inspections filed
        // before the catalog was removed still hold it in their jsonb, and an NCR raised off one
        // of those must still read as something, so the label falls back through both.
        const label = d.name || d.reason || d.failureReasonCode || 'Failed check';
        return `${String(label)}: ${String(d.notes || 'Defect observed')} (${String(d.affectedUnits || 1)} units affected)`;
      })
      .join('\n');
  } else {
    const failedParams = parameters.filter((p) => p.status === 'fail');
    if (failedParams.length > 0) {
      description = failedParams
        .map(
          (p) =>
            `Parameter "${String(p.name)}" failed: ${p.measuredValue ? `Measured ${String(p.measuredValue)}` : String(p.notes || 'Out of spec')}`,
        )
        .join('\n');
    }
  }

  if (!description.trim()) {
    description = `Non-conformance identified during incoming quality inspection on task ${task.taskNumber}.`;
  }

  // A critical or major defect class is what separates a report that holds the lot from one that
  // merely records it, so it drives severity rather than the failed-unit count. The class is the
  // failed checklist item's own, copied onto the defect when the inspection was filed.
  const hasMajorOrCritical = defects.some(
    (d) => d.severityClass === 'critical' || d.severityClass === 'major',
  );

  return { severity: hasMajorOrCritical ? 'major' : 'minor', description };
};

/** Did anything actually fail here? Mirrors the picker's SQL predicate. */
const hasFailures = (task: IqcTaskForNcr): boolean => {
  const defects = Array.isArray(task.defectSummary) ? task.defectSummary : [];
  return task.failedQty > 0 || task.status === 'rejected' || defects.length > 0;
};

/**
 * Non-Conformance Report (NCR) business logic service.
 *
 * Implements the quality non-conformance lifecycle:
 *   - Auto-prefilling technical defect observations and metadata from IQC inspection tasks
 *   - Enforcing single active NCR per IQC task
 *   - Guarding mandatory disposition approval prior to closure
 *   - Ensuring immutability on closed NCR records
 */
export const createNcrService = ({ repo }: { repo: NcrRepository }) => {
  const getDefaultDueDate = (): string => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return d.toISOString().split('T')[0]!;
  };

  /**
   * Resolves the inspection an NCR is being raised from, refusing anything that is not a genuine,
   * un-reported failure. Both entry points funnel through here so the rule cannot be true on one
   * route and false on the other.
   */
  const resolveFailedTask = async (
    orgId: string,
    iqcTaskId: string,
  ): Promise<IqcTaskForNcr> => {
    const task = await repo.findIqcTaskForPrefill(orgId, iqcTaskId);
    if (!task) {
      throw createError(404, 'IQC inspection not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    if (!hasFailures(task)) {
      throw createError(
        422,
        `IQC inspection ${task.taskNumber} recorded no failures, so there is nothing to report`,
        { code: 'IQC_TASK_NOT_FAILED' },
      );
    }

    const existingOpen = await repo.findOpenNcrByIqcTaskId(orgId, iqcTaskId);
    if (existingOpen) {
      throw createError(
        409,
        `An active NCR (${existingOpen.ncrNumber}) already exists for this IQC inspection`,
        {
          code: 'NCR_ALREADY_EXISTS',
          ncrId: existingOpen.id,
          ncrNumber: existingOpen.ncrNumber,
        },
      );
    }

    return task;
  };

  /**
   * Raise an NCR against a failed inspection.
   *
   * Part, vendor and material kind are read off the inspection and never off the request: a report
   * that named a different lot than the one that failed would be untraceable back to the material
   * it holds. Severity and deficiency accept an override, defaulting to what the inspection implies.
   */
  const createNcr = async (
    orgId: string,
    input: CreateNcrInput,
    userName: string,
  ): Promise<NcrResponse> => {
    const task = await resolveFailedTask(orgId, input.iqcTaskId);
    const draft = draftNcrFromTask(task);

    const ncrNumber = await repo.allocateNcrNumber(orgId);

    const row = await repo.createNcr({
      orgId,
      ncrNumber,
      revisionNumber: 0,
      materialKind: task.materialKind,
      mpn: task.mpn ?? null,
      vendorName: task.vendorName ?? null,
      iqcTaskId: task.id,
      severity: input.severity ?? draft.severity,
      description: input.description?.trim() || draft.description,
      dueDate: input.dueDate ?? getDefaultDueDate(),
      status: 'open',
      issuedByName: userName,
    });

    return toNcrDto({ ...row, iqcTaskNumber: task.taskNumber });
  };

  /** The one-click path from the IQC bench: same rules, no body, nothing to override. */
  const createNcrFromIqc = async (
    orgId: string,
    iqcTaskId: string,
    userName: string,
  ): Promise<NcrResponse> => createNcr(orgId, { iqcTaskId }, userName);

  const listEligibleIqcTasks = async (
    orgId: string,
    query: ListEligibleIqcTasksQuery,
  ): Promise<EligibleIqcTaskListResponse> => {
    const { items, total } = await repo.listEligibleIqcTasks(orgId, query);
    return {
      items: items.map((task) => toEligibleIqcTaskDto(task, draftNcrFromTask(task))),
      total,
    };
  };

  const getNcr = async (orgId: string, id: string): Promise<NcrResponse> => {
    const row = await repo.findNcrById(orgId, id);
    if (!row) {
      throw createError(404, 'NCR not found', { code: 'NCR_NOT_FOUND' });
    }
    return toNcrDto(row);
  };

  const listNcrs = async (
    orgId: string,
    query: ListNcrsQuery,
  ): Promise<NcrListResponse> => {
    const { items, total } = await repo.listNcrs(orgId, query);
    return { items: items.map(toNcrDto), total };
  };

  const getNcrSummary = async (orgId: string): Promise<NcrSummaryResponse> => {
    return repo.getNcrSummary(orgId);
  };

  const updateNcr = async (
    orgId: string,
    id: string,
    input: UpdateNcrInput,
  ): Promise<NcrResponse> => {
    const existing = await repo.findNcrById(orgId, id);
    if (!existing) {
      throw createError(404, 'NCR not found', { code: 'NCR_NOT_FOUND' });
    }

    if (existing.status === 'closed') {
      throw createError(409, 'Cannot modify an already closed NCR', {
        code: 'NCR_ALREADY_CLOSED',
      });
    }

    const patch: Partial<NewNcrRow> = {};
    if (input.severity !== undefined) patch.severity = input.severity;
    if (input.description !== undefined) patch.description = input.description;
    if (input.vendorName !== undefined) patch.vendorName = input.vendorName;
    if (input.mpn !== undefined) patch.mpn = input.mpn;
    if (input.dueDate !== undefined) patch.dueDate = input.dueDate;
    if (input.bumpRevision) {
      patch.revisionNumber = existing.revisionNumber + 1;
    }

    const updated = await repo.updateNcr(orgId, id, patch);
    return toNcrDto({ ...updated!, iqcTaskNumber: existing.iqcTaskNumber });
  };

  const approveDisposition = async (
    orgId: string,
    id: string,
    input: ApproveDispositionInput,
    userName: string,
  ): Promise<NcrResponse> => {
    const existing = await repo.findNcrById(orgId, id);
    if (!existing) {
      throw createError(404, 'NCR not found', { code: 'NCR_NOT_FOUND' });
    }

    if (existing.status === 'closed') {
      throw createError(409, 'Cannot approve disposition on an already closed NCR', {
        code: 'NCR_ALREADY_CLOSED',
      });
    }

    const updated = await repo.updateNcr(orgId, id, {
      disposition: input.disposition,
      dispositionNotes: input.dispositionNotes ?? null,
      dispositionApprovedAt: new Date(),
      dispositionApprovedByName: userName,
      status: 'disposition_approved',
    });

    return toNcrDto({ ...updated!, iqcTaskNumber: existing.iqcTaskNumber });
  };

  const closeNcr = async (
    orgId: string,
    id: string,
    userName: string,
  ): Promise<NcrResponse> => {
    const existing = await repo.findNcrById(orgId, id);
    if (!existing) {
      throw createError(404, 'NCR not found', { code: 'NCR_NOT_FOUND' });
    }

    if (existing.status === 'closed') {
      throw createError(409, 'NCR is already closed', {
        code: 'NCR_ALREADY_CLOSED',
      });
    }

    if (!existing.disposition) {
      throw createError(
        422,
        'Cannot close NCR without an approved material disposition',
        { code: 'DISPOSITION_REQUIRED' },
      );
    }

    const updated = await repo.updateNcr(orgId, id, {
      status: 'closed',
      closedAt: new Date(),
      closedByName: userName,
    });

    return toNcrDto({ ...updated!, iqcTaskNumber: existing.iqcTaskNumber });
  };

  return {
    createNcr,
    createNcrFromIqc,
    listEligibleIqcTasks,
    getNcr,
    listNcrs,
    getNcrSummary,
    updateNcr,
    approveDisposition,
    closeNcr,
  };
};

export type NcrService = ReturnType<typeof createNcrService>;
