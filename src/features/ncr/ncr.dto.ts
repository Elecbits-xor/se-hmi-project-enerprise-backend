import type { NcrRow } from '../../db/schema/ncr.js';
import type { IqcTaskForNcr } from './ncr.repository.js';
import type { EligibleIqcTaskResponse, NcrResponse, NcrSeverity } from './ncr.schema.js';

/**
 * Pure row -> DTO mapper for Non-Conformance Reports.
 *
 * Keeps serialization rules isolated from business logic so changes to response contracts fail to
 * compile immediately if the mapper drifts.
 */
export const toNcrDto = (
  row: NcrRow & { iqcTaskNumber?: string | null },
): NcrResponse => ({
  id: row.id,
  orgId: row.orgId,
  ncrNumber: row.ncrNumber,
  revisionNumber: row.revisionNumber,
  materialKind: row.materialKind,
  mpn: row.mpn ?? null,
  vendorName: row.vendorName ?? null,
  iqcTaskId: row.iqcTaskId ?? null,
  iqcTaskNumber: row.iqcTaskNumber ?? null,
  severity: row.severity as NcrResponse['severity'],
  description: row.description,
  dueDate: row.dueDate ? String(row.dueDate) : null,
  disposition: (row.disposition as NcrResponse['disposition']) ?? null,
  dispositionNotes: row.dispositionNotes ?? null,
  dispositionApprovedAt: row.dispositionApprovedAt
    ? new Date(row.dispositionApprovedAt).toISOString()
    : null,
  dispositionApprovedByName: row.dispositionApprovedByName ?? null,
  status: row.status as NcrResponse['status'],
  issuedByName: row.issuedByName,
  closedAt: row.closedAt ? new Date(row.closedAt).toISOString() : null,
  closedByName: row.closedByName ?? null,
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

/**
 * Inspection row -> picker option.
 *
 * Takes the draft alongside the row rather than recomputing it, so the severity and deficiency the
 * dropdown offers are literally the ones the create call would write.
 */
export const toEligibleIqcTaskDto = (
  task: IqcTaskForNcr,
  draft: { severity: NcrSeverity; description: string },
): EligibleIqcTaskResponse => ({
  id: task.id,
  taskNumber: task.taskNumber,
  status: task.status,
  materialKind: task.materialKind,
  mpn: task.mpn ?? null,
  vendorName: task.vendorName ?? null,
  lotNumber: task.lotNumber ?? null,
  grnNumber: task.grnNumber ?? null,
  inspectedQty: task.inspectedQty,
  failedQty: task.failedQty,
  inspectedAt: task.inspectedAt ? new Date(task.inspectedAt).toISOString() : null,
  suggestedSeverity: draft.severity,
  suggestedDescription: draft.description,
});
