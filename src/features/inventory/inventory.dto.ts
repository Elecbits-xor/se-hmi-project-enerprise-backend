import type {
  InventoryItemSummaryRow,
  MaterialIdentityRow,
  InventoryItemWithCreator,
  MaterialPackagingRow,
} from './inventory.repository.js';
import type {
  InventoryItem,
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

const specString = (specs: unknown, key: string): string | null =>
  specs &&
  typeof specs === 'object' &&
  key in specs &&
  typeof (specs as Record<string, unknown>)[key] === 'string'
    ? ((specs as Record<string, unknown>)[key] as string)
    : null;

export const toInventoryPackaging = (row: MaterialPackagingRow): InventoryPackaging => ({
  id: row.id,
  packagingId: row.packagingId,
  supplierPartNumber: specString(row.specs, 'supplierPartNumber'),
  specs: (row.specs ?? {}) as InventoryPackaging['specs'],
  moq: row.moq,
  leadTimeDays: row.leadTimeDays,
  currency: row.currency as InventoryPackaging['currency'],
  priceBreaks: row.priceBreaks as InventoryPackaging['priceBreaks'],
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/** The identity half, shared by the detail and summary shapes. */
const baseFields = (row: MaterialIdentityRow) => ({
  id: row.id,
  orgId: row.orgId,
  componentId: row.componentId,
  mpn:
    row.specs &&
    typeof row.specs === 'object' &&
    'mpn' in row.specs &&
    typeof row.specs.mpn === 'string'
      ? row.specs.mpn
      : null,
  manufacturer: row.manufacturer,
  materialCode: row.materialCode,
  itemType: row.itemType,
  // Stored as a validated object; passed through untouched, as the numbers are.
  specs: (row.specs ?? {}) as Record<string, unknown>,
  description: row.description,
  name: row.name,
  revision: row.revision,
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
  packagings: MaterialPackagingRow[],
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
  stockLocations: row.stockLocations,
});
