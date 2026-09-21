import createError from 'http-errors';
import type { NewNcrRow } from '../../db/schema/ncr.js';
import { toNcrDto } from './ncr.dto.js';
import type { NcrRepository } from './ncr.repository.js';
import type {
  ApproveDispositionInput,
  CreateNcrInput,
  ListNcrsQuery,
  NcrListResponse,
  NcrResponse,
  NcrSummaryResponse,
  UpdateNcrInput,
} from './ncr.schema.js';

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

  const createNcr = async (
    orgId: string,
    input: CreateNcrInput,
    userName: string,
  ): Promise<NcrResponse> => {
    const ncrNumber = await repo.allocateNcrNumber(orgId);
    const dueDate = input.dueDate ?? getDefaultDueDate();

    const row = await repo.createNcr({
      orgId,
      ncrNumber,
      revisionNumber: 0,
      materialKind: input.materialKind,
      mpn: input.mpn ?? null,
      vendorName: input.vendorName ?? null,
      iqcTaskId: input.iqcTaskId ?? null,
      severity: input.severity,
      description: input.description,
      dueDate,
      status: 'open',
      issuedByName: userName,
    });

    if (row.iqcTaskId) {
      const full = await repo.findNcrById(orgId, row.id);
      if (full) return toNcrDto(full);
    }
    return toNcrDto(row);
  };

  const createNcrFromIqc = async (
    orgId: string,
    iqcTaskId: string,
    userName: string,
  ): Promise<NcrResponse> => {
    const task = await repo.findIqcTaskForPrefill(orgId, iqcTaskId);
    if (!task) {
      throw createError(404, 'IQC task not found', {
        code: 'IQC_TASK_NOT_FOUND',
      });
    }

    const existingOpen = await repo.findOpenNcrByIqcTaskId(orgId, iqcTaskId);
    if (existingOpen) {
      throw createError(
        409,
        `An active NCR (${existingOpen.ncrNumber}) already exists for this IQC task`,
        {
          code: 'NCR_ALREADY_EXISTS',
          ncrId: existingOpen.id,
          ncrNumber: existingOpen.ncrNumber,
        },
      );
    }

    // Compile description from defect summary and parameter failures
    let description = '';
    const defects = Array.isArray(task.defectSummary)
      ? (task.defectSummary as Record<string, unknown>[])
      : [];
    const parameters = Array.isArray(task.parameterResults)
      ? (task.parameterResults as Record<string, unknown>[])
      : [];

    if (defects.length > 0) {
      description = defects
        .map(
          (d) =>
            `[${String(d.failureReasonCode || 'DEFECT')}] ${String(d.reason || d.notes || 'Defect observed')} (${String(d.affectedUnits || 1)} units affected)`,
        )
        .join('\n');
    } else if (parameters.length > 0) {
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

    // Determine default severity: major if critical/major defects found
    const hasMajorOrCritical = defects.some(
      (d) => d.severityClass === 'critical' || d.severityClass === 'major',
    );
    const severity = hasMajorOrCritical ? 'major' : 'minor';

    const ncrNumber = await repo.allocateNcrNumber(orgId);

    const row = await repo.createNcr({
      orgId,
      ncrNumber,
      revisionNumber: 0,
      materialKind: task.materialKind,
      mpn: task.mpn || null,
      vendorName: task.vendorName || null,
      iqcTaskId: task.id,
      severity,
      description,
      dueDate: getDefaultDueDate(),
      status: 'open',
      issuedByName: userName,
    });

    return toNcrDto({ ...row, iqcTaskNumber: task.taskNumber });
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
    getNcr,
    listNcrs,
    getNcrSummary,
    updateNcr,
    approveDisposition,
    closeNcr,
  };
};

export type NcrService = ReturnType<typeof createNcrService>;
