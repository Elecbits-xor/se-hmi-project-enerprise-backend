import type {
  InventoryEventRow,
  InventoryItemSummaryRow,
  InventoryItemWithCreator,
  InventoryPackagingRow,
} from './inventory.repository.js';
import type {
  InventoryItem,
  InventoryItemEvent,
  InventoryItemSummary,
  InventoryPackaging,
} from './inventory.types.js';

/**
 * Row -> response DTO mappers for inventory. Pure, no I/O — the one place a row becomes
 * the API shape, so the service stays rules + orchestration. Each return type is the
 * Zod-inferred DTO, so a schema change breaks compilation here until the mapper follows.
 *
 * `priceBreaks` comes back as `unknown` from the driver and `currency` as a plain string;
 * both were validated by Zod on write, so they are narrowed rather than re-parsed.
 */

export const toInventoryPackaging = (row: InventoryPackagingRow): InventoryPackaging => ({
  id: row.id,
  packaging: row.packaging,
  supplierPartNumber: row.supplierPartNumber,
  stock: row.stock,
  moq: row.moq,
  leadTimeDays: row.leadTimeDays,
  currency: row.currency as InventoryPackaging['currency'],
  priceBreaks: row.priceBreaks as InventoryPackaging['priceBreaks'],
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/** The identity half, shared by the detail and summary shapes. */
const baseFields = (row: InventoryItemWithCreator) => ({
  id: row.id,
  orgId: row.orgId,
  componentId: row.componentId,
  mpn: row.mpn,
  manufacturer: row.manufacturer,
  internalPartNumber: row.internalPartNumber,
  description: row.description,
  location: row.location,
  // The id is what decides whether there is a creator at all — the name is joined and can
  // be null on its own, so keying off it would drop a creator whose user has no full name.
  createdByMembership: row.createdByMembershipId
    ? { id: row.createdByMembershipId, name: row.createdByName }
    : null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toInventoryItem = (
  row: InventoryItemWithCreator,
  packagings: InventoryPackagingRow[],
): InventoryItem => ({
  ...baseFields(row),
  packagings: packagings.map(toInventoryPackaging),
});

export const toInventoryItemSummary = (
  row: InventoryItemSummaryRow,
): InventoryItemSummary => ({
  ...baseFields(row),
  totalStock: row.totalStock,
  packagingCount: row.packagingCount,
});

/**
 * An event row -> its timeline entry. `actor` collapses the membership id and the
 * resolved name into one nullable object: null is the automatic path (nobody authored
 * it), which is exactly what the UI renders as the System badge — so the client reads one
 * field instead of inferring the entry route from two.
 */
export const toInventoryItemEvent = (row: InventoryEventRow): InventoryItemEvent => ({
  id: row.id,
  eventType: row.eventType,
  actor: row.createdByMembershipId
    ? { membershipId: row.createdByMembershipId, name: row.actorName }
    : null,
  details: row.details ?? null,
  note: row.note,
  createdAt: row.createdAt.toISOString(),
});
