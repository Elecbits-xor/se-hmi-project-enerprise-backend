import { toAddressSnapshot } from '../orders/orders.dto.js';
import type {
  NcrLineRow,
  VendorReturnNoteSummaryRow,
} from './ncr.return-note.repository.js';
import type {
  EligibleReturnNcr,
  VendorReturnNoteLine,
  VendorReturnNoteResponse,
  VendorReturnNoteSummary,
} from './ncr.return-note.schema.js';

export const toVendorReturnNoteLine = (row: NcrLineRow): VendorReturnNoteLine => ({
  ncrId: row.ncrId,
  ncrNumber: row.ncrNumber,
  iqcTaskNumber: row.iqcTaskNumber,
  materialKind: row.materialKind,
  mpn: row.mpn ?? null,
  manufacturer: row.manufacturer ?? null,
  lotNumber: row.lotNumber ?? null,
  manufacturerLotCode: row.manufacturerLotCode ?? null,
  dateCode: row.dateCode ?? null,
  grnNumber: row.grnNumber,
  inwardNumber: row.inwardNumber,
  poNumber: row.poNumber ?? null,
  quantity: row.quantity,
  severity: row.severity,
  defect: row.defect,
});

export const toEligibleReturnNcr = (row: NcrLineRow): EligibleReturnNcr => ({
  ...toVendorReturnNoteLine(row),
  status: row.status,
  inwardId: row.inwardId,
  vendorOrgId: row.vendorOrgId ?? null,
  vendorName: row.vendorName,
  projectId: row.projectId ?? null,
  projectName: row.projectName ?? null,
  dispositionApprovedAt: row.dispositionApprovedAt
    ? new Date(row.dispositionApprovedAt).toISOString()
    : null,
});

export const toVendorReturnNoteSummary = (
  row: VendorReturnNoteSummaryRow,
): VendorReturnNoteSummary => ({
  id: row.id,
  noteNumber: row.noteNumber,
  noteType: row.noteType,
  vendorOrgId: row.vendorOrgId ?? null,
  vendorName: row.vendorName,
  projectId: row.projectId ?? null,
  projectName: row.projectName ?? null,
  remarks: row.remarks ?? null,
  createdByName: row.createdByName,
  createdAt: new Date(row.createdAt).toISOString(),
  lineCount: row.lineCount,
  totalQuantity: row.totalQuantity,
});

export const toVendorReturnNote = (
  row: VendorReturnNoteSummaryRow & { orgName: string },
  lines: NcrLineRow[],
): VendorReturnNoteResponse => ({
  ...toVendorReturnNoteSummary(row),
  orgName: row.orgName,
  vendorAddress: toAddressSnapshot(row.vendorAddressSnapshot),
  senderAddress: toAddressSnapshot(row.senderAddressSnapshot),
  lines: lines.map(toVendorReturnNoteLine),
});
