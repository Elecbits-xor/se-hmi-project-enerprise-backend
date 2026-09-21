import type { CapaRow } from '../../db/schema/capa.js';
import type { CapaResponse } from './capa.schema.js';

/**
 * Pure row -> DTO mapper for Corrective & Preventive Actions (CAPA).
 *
 * Keeps serialization rules isolated from business logic so changes to response contracts fail to
 * compile immediately if the mapper drifts.
 */
export const toCapaDto = (
  row: CapaRow & { ncrNumber?: string | null },
): CapaResponse => ({
  id: row.id,
  orgId: row.orgId,
  capaNumber: row.capaNumber,
  ncrId: row.ncrId ?? null,
  ncrNumber: row.ncrNumber ?? null,
  title: row.title,
  description: row.description,
  rootCause: row.rootCause ?? null,
  immediateCorrection: row.immediateCorrection ?? null,
  actionPlan: row.actionPlan ?? null,
  verificationPlan: row.verificationPlan ?? null,
  status: row.status as CapaResponse['status'],
  ownerName: row.ownerName ?? null,
  targetDate: row.targetDate ? String(row.targetDate) : null,
  closedAt: row.closedAt ? new Date(row.closedAt).toISOString() : null,
  closedByName: row.closedByName ?? null,
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});
