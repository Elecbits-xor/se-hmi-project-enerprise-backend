import { absoluteUrl } from '../../shared/helpers/helpers.js';
import type {
  CatalogueEntry,
  InventoryItemDetailRow,
  InventoryItemSummaryRow,
  MaterialIdentityRow,
  MaterialPackagingRow,
} from './inventory.repository.js';
import type {
  InventoryItem,
  InventoryItemSummary,
  InventoryPackaging,
  MpnLookup,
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

export const toInventoryPackaging = (
  row: MaterialPackagingRow & { packagingName?: string | null },
): InventoryPackaging => ({
  id: row.id,
  packagingId: row.packagingId,
  // The master's word for this form. Null only where the row outlived the form it names.
  packaging: row.packagingName ?? null,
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

/** `numeric` arrives from the driver as a string, to keep its precision; the API speaks numbers. */
const numericOrNull = (value: string | null): number | null =>
  value === null ? null : Number(value);

export const toInventoryItem = (
  row: InventoryItemDetailRow,
  packagings: MaterialPackagingRow[],
): InventoryItem => ({
  ...baseFields(row),
  baseUom: {
    id: row.baseUomId,
    code: row.baseUomCode,
    name: row.baseUomName,
    symbol: row.baseUomSymbol,
  },
  trackingMethod: row.trackingMethod,
  shelfLifeApplicable: row.shelfLifeApplicable,
  shelfLifeDays: row.shelfLifeDays,
  minRemainingShelfLifeDays: row.minRemainingShelfLifeDays,
  // The joined fields are null together exactly when the item has no level.
  mslLevel:
    row.mslLevelId && row.mslCode && row.mslName && row.mslFloorLife
      ? {
          id: row.mslLevelId,
          code: row.mslCode,
          name: row.mslName,
          floorLife: row.mslFloorLife,
        }
      : null,
  rohsStatus: row.rohsStatus,
  // `char(8)` pads a 4- or 6-digit code with spaces; the code is the digits.
  hsnCode: row.hsnCode?.trim() || null,
  minStorageTemperatureC: numericOrNull(row.minStorageTemperatureC),
  maxStorageTemperatureC: numericOrNull(row.maxStorageTemperatureC),
  inspectionRequired: row.inspectionRequired,
  isEsdSensitive: row.isEsdSensitive,
  isStockable: row.isStockable,
  status: row.status,
  packagings: packagings.map(toInventoryPackaging),
});

export const toInventoryItemSummary = (
  row: InventoryItemSummaryRow,
): InventoryItemSummary => ({
  ...baseFields(row),
  totalStock: row.totalStock,
  usableQty: row.usableStock,
  reservedQty: row.reservedStock,
  freeQty: Math.max(0, row.usableStock - row.reservedStock),
  packagingCount: row.packagingCount,
  stockLocations: row.stockLocations,
});

/** What the service gathered about an MPN -> the preview the add-part form shows. */
export const toMpnLookup = (found: {
  mpn: string;
  existingItem: { id: string; materialCode: string; name: string } | undefined;
  entry: CatalogueEntry | undefined;
  distributorCategory: MpnLookup['distributorCategory'] | undefined;
  category: { code: string; name: string };
  timedOut: boolean;
}): MpnLookup => ({
  mpn: found.mpn,
  existingItem: found.existingItem ?? null,
  part: found.entry
    ? {
        componentId: found.entry.id,
        mpn: found.entry.mpn,
        manufacturer: found.entry.manufacturer,
        description: found.entry.description,
        // Absolute even for a link stored before the providers made it so: the form prefills it
        // and refuses a protocol-relative one.
        datasheetUrl: absoluteUrl(found.entry.datasheetUrl),
        imageUrl: absoluteUrl(found.entry.imageUrl),
        lifecycleStatus: found.entry.lifecycleStatus,
      }
    : null,
  distributorCategory: found.distributorCategory ?? null,
  category: found.category,
  timedOut: found.timedOut,
});
