import type {
  DispositionPostingRow,
  IqcTaskForNcr,
  NcrReadRow,
} from './ncr.repository.js';
import type {
  EligibleIqcTaskResponse,
  NcrMaterialOutcome,
  NcrResponse,
  NcrSeverity,
} from './ncr.schema.js';

/**
 * Pure row -> DTO mapper for Non-Conformance Reports.
 *
 * Keeps serialization rules isolated from business logic so changes to response contracts fail to
 * compile immediately if the mapper drifts.
 */
/**
 * The ledger's legs -> what the NCR page states about the material.
 *
 * `quantity` counts only what LEFT `rejected`, as a positive number: the legs balance for every
 * disposition that keeps the goods, so summing all of them would always read zero and say
 * nothing. Returns null for an NCR whose disposition was never posted, which is what lets the
 * page stay silent rather than describe a move that did not happen.
 */
export const toNcrMaterialOutcome = (
  rows: DispositionPostingRow[],
): NcrMaterialOutcome | null => {
  const first = rows[0];
  if (!first) return null;
  return {
    transactionNo: first.transactionNo,
    reason: first.reason,
    postedAt: new Date(first.postedAt).toISOString(),
    // What the decision acted on: the units it drew out of `rejected` (or out of quarantine,
    // when the NCR was closed before the verdict), less a sort's remainder sent back to
    // `rejected` to wait for its own decision.
    quantity: rows.reduce((sum, r) => {
      if (
        r.quantity < 0 &&
        (r.qualityState === 'rejected' || r.qualityState === 'quarantine')
      )
        return sum - r.quantity;
      if (r.quantity > 0 && r.qualityState === 'rejected') return sum - r.quantity;
      return sum;
    }, 0),
    movements: rows.map((r) => ({
      binCode: r.binCode,
      lotCode: r.lotCode,
      qualityState: r.qualityState,
      quantity: r.quantity,
    })),
  };
};

export const toNcrDto = (
  row: NcrReadRow & { materialOutcome?: NcrMaterialOutcome | null },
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
  affectedQty: row.affectedQty,
  project:
    row.projectId && row.projectType
      ? {
          id: row.projectId,
          name: row.projectName,
          type: row.projectType,
          isOwn: row.projectOrgId === row.orgId,
        }
      : null,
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
  vendorReturnNoteId: row.vendorReturnNoteId ?? null,
  vendorReturnNoteNumber: row.vendorReturnNoteNumber ?? null,
  materialOutcome: row.materialOutcome ?? null,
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
