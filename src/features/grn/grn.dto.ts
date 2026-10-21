import type { GrnLineWithPart, GrnSummaryRow, GrnWithInward } from './grn.repository.js';
import type { Grn, GrnLine, GrnList, GrnSummary } from './grn.types.js';

/**
 * Row -> response DTO mappers for GRNs. Pure, no I/O. Each return type is the Zod-inferred DTO,
 * so a schema change breaks compilation here until the mapper follows.
 */

export const toGrnLine = (row: GrnLineWithPart): GrnLine => ({
  id: row.id,
  lineNo: row.lineNo,
  inwardLineId: row.inwardLineId,
  mpn: row.mpn,
  materialKind: row.materialKind ?? null,
  manufacturer: row.manufacturer,
  description: row.description,
  cpn: row.cpn ?? null,
  msl: row.msl ?? null,
  rohsStatus: row.rohsStatus ?? null,
  materialCode: row.materialCode ?? null,
  category: row.category ?? null,
  lotNumber: row.lotNumber,
  manufacturerLotCode: row.manufacturerLotCode,
  dateCode: row.dateCode ?? null,
  manufacturerVerified: row.manufacturerVerified,
  physicalConditionVerified: row.physicalConditionVerified,
  lotInformationVerified: row.lotInformationVerified,
  packaging: row.packaging ?? null,
  receivedQty: row.receivedQty,
  acceptedQty: row.acceptedQty,
  rejectedQty: row.rejectedQty,
  shelfLifeApplicable: row.shelfLifeApplicable ?? false,
  shelfLifeDuration: row.shelfLifeDuration ?? null,
  shelfLifeUnit: row.shelfLifeUnit ?? null,
  manufacturingDate: row.manufacturingDate?.toISOString() ?? null,
  expiryDate: row.expiryDate?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});

export const toGrn = (
  row: GrnWithInward,
  lines: GrnLineWithPart[],
  notStockedLineNos: number[] = [],
): Grn => ({
  id: row.id,
  orgId: row.orgId,
  grnNumber: row.grnNumber,
  status: row.status,
  inwardId: row.inwardId,
  inwardNumber: row.inwardNumber,
  vendorName: row.vendorName,
  remarks: row.remarks,
  cancellationReason: row.cancellationReason,
  createdByMembershipId: row.createdByMembershipId,
  createdByName: row.createdByName,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  lines: lines.map(toGrnLine),
  // Only the create path knows this; a later read has no record of which packages were skipped,
  // so it reports an empty list rather than a stale one.
  notStockedLineNos,
});

/** The list row: a subset, not a reuse of `toGrn`, because no lines are loaded and an empty
 *  array would claim the document has none. */
export const toGrnSummary = (row: GrnSummaryRow): GrnSummary => ({
  id: row.id,
  grnNumber: row.grnNumber,
  status: row.status,
  inwardId: row.inwardId,
  inwardNumber: row.inwardNumber,
  vendorName: row.vendorName,
  lineCount: row.lineCount,
  receivedQtyTotal: row.receivedQtyTotal,
  createdAt: row.createdAt.toISOString(),
});

export const toGrnList = (
  rows: GrnSummaryRow[],
  pagination: { total: number; limit: number; offset: number },
): GrnList => ({
  grns: rows.map(toGrnSummary),
  pagination,
});
