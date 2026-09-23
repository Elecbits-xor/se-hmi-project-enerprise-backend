import type { ContainerWithRefs } from './containers.repository.js';
import type { Container } from './containers.types.js';

/**
 * Row -> response DTO mapper for containers. Pure, no I/O — the one place a row becomes the API
 * shape, so the service stays rules + orchestration. The return type is the Zod-inferred DTO, so
 * a schema change breaks compilation here until the mapper follows.
 */

/**
 * A `numeric` column as a number. The driver hands these back as strings to protect precision it
 * cannot know the caller does not need — but a capacity is compared against a count, and a string
 * compares lexically ("9" > "10"). A three-decimal capacity is well inside a double.
 */
const toNumber = (value: string | null): number | null =>
  value === null ? null : Number(value);

/**
 * The membership that created the row, collapsed with its joined name into one nullable object.
 * The ID decides whether there is a creator at all: the name is independently nullable, so keying
 * off it would erase a creator who never set a full name.
 */
const createdBy = (row: ContainerWithRefs) =>
  row.createdByMembershipId
    ? { id: row.createdByMembershipId, name: row.createdByName }
    : null;

/**
 * WHAT the carrier is — the `packagings` row its type names. Not conditional like the two below:
 * the column is NOT NULL behind a foreign key and the read joins it with an inner join, so there is
 * no "missing form" case to represent. `name` is what a picker shows ('Reel'); `symbol` is what
 * prints in running text ("10000 pcs on 2 reels").
 */
const containerType = (row: ContainerWithRefs) => ({
  id: row.containerTypeId,
  code: row.packagingCode,
  name: row.packagingName,
  symbol: row.packagingSymbol,
});

/**
 * Where the carrier is. Keyed off `currentBinId` rather than off the joined columns, so a bin that
 * somehow failed to join reads as a missing join instead of as "this tray is nowhere".
 */
const currentBin = (row: ContainerWithRefs) =>
  row.currentBinId && row.binCode !== null && row.binWarehouseId !== null
    ? {
        id: row.currentBinId,
        binCode: row.binCode,
        name: row.binName ?? '',
        warehouseId: row.binWarehouseId,
      }
    : null;

/** The unit the capacity is stated in, on the same reasoning as the bin above. */
const capacityUom = (row: ContainerWithRefs) =>
  row.capacityUomId && row.uomCode !== null && row.uomSymbol !== null
    ? { id: row.capacityUomId, code: row.uomCode, symbol: row.uomSymbol }
    : null;

export const toContainer = (row: ContainerWithRefs): Container => ({
  id: row.id,
  orgId: row.orgId,
  containerCode: row.containerCode,
  containerTypeId: row.containerTypeId,
  containerType: containerType(row),
  name: row.name,
  currentBinId: row.currentBinId,
  currentBin: currentBin(row),
  capacityQuantity: toNumber(row.capacityQuantity),
  capacityUomId: row.capacityUomId,
  capacityUom: capacityUom(row),
  isEsdProtected: row.isEsdProtected,
  allowsMixedItems: row.allowsMixedItems,
  note: row.note,
  status: row.status,
  createdByMembership: createdBy(row),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
