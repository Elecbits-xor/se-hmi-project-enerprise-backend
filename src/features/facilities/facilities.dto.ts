import { toAddressDto } from '../billing/billing.dto.js';
import type {
  PlantSummaryRow,
  PlantWithNames,
  WarehouseWithNames,
} from './facilities.repository.js';
import type { Plant, PlantSummary, Warehouse } from './facilities.types.js';

/**
 * Row -> response DTO mappers for facilities. Pure, no I/O — the one place a row becomes
 * the API shape, so the service stays rules + orchestration. Each return type is the
 * Zod-inferred DTO, so a schema change breaks compilation here until the mapper follows.
 */

/**
 * A membership id + its joined name, collapsed into the one nullable object the response
 * carries. The ID is what decides whether there is a person at all: the name is joined and
 * independently nullable, so keying off it would erase a manager who simply never set a
 * full name.
 */
const toMembershipRef = (
  membershipId: string | null,
  name: string | null,
): { id: string; name: string | null } | null =>
  membershipId ? { id: membershipId, name } : null;

/** What both facility shapes carry, mapped once. */
const facilityFields = (row: PlantWithNames | WarehouseWithNames) => ({
  id: row.id,
  orgId: row.orgId,
  name: row.name,
  addressId: row.addressId,
  // Mapped by billing's own mapper, not re-written here: the response says `Address`, so the
  // one function that produces that shape should be the one producing it. A column added to
  // `addresses` then reaches a plant without anyone editing this file.
  address: row.address ? toAddressDto(row.address) : null,
  note: row.note,
  manager: toMembershipRef(row.managerMembershipId, row.managerName),
  createdByMembership: toMembershipRef(row.createdByMembershipId, row.createdByName),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toPlant = (row: PlantWithNames): Plant => ({
  ...facilityFields(row),
  plantCode: row.plantCode,
  timezone: row.timezone,
  status: row.status,
});

export const toPlantSummary = (row: PlantSummaryRow): PlantSummary => ({
  ...toPlant(row),
  activeWarehouseCount: row.activeWarehouseCount,
});

export const toWarehouse = (row: WarehouseWithNames): Warehouse => ({
  ...facilityFields(row),
  warehouseCode: row.warehouseCode,
  plantId: row.plantId,
  status: row.status,
});
