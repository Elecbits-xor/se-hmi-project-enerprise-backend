import type { InwardDiscrepancyRow, InwardRow } from '../../db/schema/index.js';
import type {
  BomType,
  MaterialKind,
  MaterialType,
} from '../../shared/constants/constants.js';
import type {
  InwardDocumentJoinedRow,
  InwardLineWithPart,
  InwardPhotoJoinedRow,
  InwardSummaryRow,
} from './inward.repository.js';
import type {
  Inward,
  InwardDiscrepancy,
  InwardDocument,
  InwardLine,
  InwardList,
  InwardPhoto,
  InwardSummary,
} from './inward.types.js';

/**
 * Row -> response DTO mappers for receiving. Pure, no I/O — the one place a row becomes the API
 * shape, so the service stays rules + orchestration. Each return type is the Zod-inferred DTO,
 * so a schema change breaks compilation here until the mapper follows.
 *
 * Timestamps go out as ISO strings; the schemas declare them `.datetime()`, and handing a `Date`
 * to the client would serialize the same way while typechecking as something else.
 */

/**
 * What a line is shown as. A Mechanical or Other sourcing BOM is ordered, and so received, as
 * component sourcing; the project's BOM type is what says it is not an electronic part. Any other
 * line is shown as its stored kind.
 */
const materialTypeOf = (
  kind: MaterialKind | null,
  bomType: BomType | null | undefined,
): MaterialType | null => {
  if (
    (kind === 'component' || kind === null) &&
    (bomType === 'mechanical' || bomType === 'other')
  ) {
    return bomType;
  }
  return kind;
};

export const toInwardLine = (row: InwardLineWithPart): InwardLine => ({
  id: row.id,
  lineNo: row.lineNo,
  componentId: row.componentId,
  orderId: row.orderId,
  orderItemId: row.orderItemId,
  shipmentId: row.shipmentId,
  shipmentItemId: row.shipmentItemId,
  mpn: row.mpn,
  manufacturer: row.manufacturer,
  description: row.description,
  cpn: row.cpn,
  lotNumber: row.lotNumber,
  manufacturerLotCode: row.manufacturerLotCode,
  dateCode: row.dateCode,
  msl: row.msl,
  rohsStatus: row.rohsStatus,
  materialCode: row.materialCode ?? null,
  materialKind: row.materialKind,
  materialType: materialTypeOf(row.materialKind, row.bomType),
  category: row.category ?? null,
  unit: row.unit,
  expectedQty: row.expectedQty,
  receivedQty: row.receivedQty,
  remarks: row.remarks,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toInwardDiscrepancy = (row: InwardDiscrepancyRow): InwardDiscrepancy => ({
  id: row.id,
  orgId: row.orgId,
  inwardId: row.inwardId,
  inwardLineId: row.inwardLineId,
  discrepancyNumber: row.discrepancyNumber,
  category: row.category,
  status: row.status,
  affectedQty: row.affectedQty,
  remarks: row.remarks,
  immediateActionTaken: row.immediateActionTaken ?? null,
  disposition: row.disposition ?? null,
  resolutionRemarks: row.resolutionRemarks ?? null,
  resolvedAt: row.resolvedAt?.toISOString() ?? null,
  resolvedByMembershipId: row.resolvedByMembershipId,
  createdByMembershipId: row.createdByMembershipId,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toInwardDocument = (row: InwardDocumentJoinedRow): InwardDocument => ({
  id: row.id,
  kind: row.kind,
  documentId: row.documentId,
  // Both come from the LEFT join, so both are null for the PO — and for a file whose
  // `documents` row is gone, which the FK makes unreachable but the type still admits.
  filename: row.filename,
  location: row.location,
  verifiedAt: row.verifiedAt?.toISOString() ?? null,
  verifiedByMembershipId: row.verifiedByMembershipId,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toInwardPhoto = (row: InwardPhotoJoinedRow): InwardPhoto => ({
  id: row.id,
  kind: row.kind,
  documentId: row.documentId,
  filename: row.filename,
  location: row.location,
  createdAt: row.createdAt.toISOString(),
});

export const toInward = (
  row: InwardRow,
  lines: InwardLineWithPart[],
  discrepancies: InwardDiscrepancyRow[] = [],
  documents: InwardDocumentJoinedRow[] = [],
  photos: InwardPhotoJoinedRow[] = [],
): Inward => ({
  id: row.id,
  orgId: row.orgId,
  inwardNumber: row.inwardNumber,
  shipmentNumber: row.shipmentNumber,
  status: row.status,
  source: row.source,
  kind: row.kind,
  vendorOrgId: row.vendorOrgId,
  vendorName: row.vendorName,
  poNumber: row.poNumber,
  challanNumber: row.challanNumber,
  challanDate: row.challanDate?.toISOString() ?? null,
  warehouseId: row.warehouseId,
  vehicleNumber: row.vehicleNumber,
  vehicleType: row.vehicleType,
  driverName: row.driverName,
  driverPhone: row.driverPhone,
  packageCondition: row.packageCondition,
  arrivedAt: row.arrivedAt?.toISOString() ?? null,
  documentMatched: row.documentMatched ?? true,
  receivedCartonCount: row.receivedCartonCount,
  shipmentId: row.shipmentId,
  orderId: row.orderId,
  projectId: row.projectId,
  expectedDeliveryAt: row.expectedDeliveryAt?.toISOString() ?? null,
  expectedCartonCount: row.expectedCartonCount,
  remarks: row.remarks,
  createdByMembershipId: row.createdByMembershipId,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  // Sorted by the caller (the insert returns them in line order); mapped here rather than
  // sorted here, because ordering is a query concern and this file does no work but shape.
  lines: lines.map(toInwardLine),
  discrepancies: discrepancies.map(toInwardDiscrepancy),
  documents: documents.map(toInwardDocument),
  photos: photos.map(toInwardPhoto),
});

/**
 * The list row. A deliberate subset of `toInward`, not a reuse of it: a list of twenty receipts
 * has no lines loaded, and returning the detail shape with an empty `lines` array would tell a
 * client the receipt has none.
 */
export const toInwardSummary = (row: InwardSummaryRow): InwardSummary => ({
  id: row.id,
  inwardNumber: row.inwardNumber,
  shipmentNumber: row.shipmentNumber,
  status: row.status,
  source: row.source,
  kind: row.kind,
  vendorOrgId: row.vendorOrgId,
  vendorName: row.vendorName,
  poNumber: row.poNumber,
  orderId: row.orderId,
  shipmentId: row.shipmentId,
  challanNumber: row.challanNumber,
  challanDate: row.challanDate?.toISOString() ?? null,
  expectedDeliveryAt: row.expectedDeliveryAt?.toISOString() ?? null,
  expectedCartonCount: row.expectedCartonCount,
  documentMatched: row.documentMatched ?? true,
  lineCount: row.lineCount,
  expectedQtyTotal: row.expectedQtyTotal,
  discrepancyCount: row.discrepancyCount ?? 0,
  hasOpenDiscrepancies: row.hasOpenDiscrepancies ?? false,
  createdAt: row.createdAt.toISOString(),
});

export const toInwardList = (
  rows: InwardSummaryRow[],
  pagination: { total: number; limit: number; offset: number },
): InwardList => ({
  inwards: rows.map(toInwardSummary),
  pagination,
});
