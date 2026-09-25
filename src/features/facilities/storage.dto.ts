import type {
  AisleWithCreator,
  BinWithCreator,
  RackWithCreator,
  ShelfWithCreator,
  ZoneWithCreator,
} from './storage.repository.js';
import type { Aisle, Bin, Rack, Shelf, Zone } from './storage.types.js';

/**
 * Row -> response DTO mappers for the storage grid. Pure, no I/O — the one place a row becomes
 * the API shape, so the service stays rules + orchestration. Each return type is the
 * Zod-inferred DTO, so a schema change breaks compilation here until the mapper follows.
 */

/**
 * A `numeric` column as a number. The driver hands these back as strings to protect precision
 * it cannot know the caller does not need — but a temperature band and a load rating are
 * compared against readings, and a string compares lexically ("9" > "10"). These columns are
 * two-decimal measurements well inside a double, so the conversion loses nothing.
 */
const toNumber = (value: string | null): number | null =>
  value === null ? null : Number(value);

/**
 * The membership that created the row, collapsed with its joined name into one nullable
 * object. The ID decides whether there is a creator at all: the name is independently
 * nullable, so keying off it would erase a creator who never set a full name.
 */
const createdBy = (row: {
  createdByMembershipId: string | null;
  createdByName: string | null;
}) =>
  row.createdByMembershipId
    ? { id: row.createdByMembershipId, name: row.createdByName }
    : null;

/** What every level's response carries. */
const storageFields = (
  row:
    | ZoneWithCreator
    | AisleWithCreator
    | RackWithCreator
    | ShelfWithCreator
    | BinWithCreator,
) => ({
  id: row.id,
  orgId: row.orgId,
  warehouseId: row.warehouseId,
  name: row.name,
  status: row.status,
  createdByMembership: createdBy(row),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toZone = (row: ZoneWithCreator): Zone => ({
  ...storageFields(row),
  zoneCode: row.zoneCode,
  isEsdProtected: row.isEsdProtected,
  minTemperatureC: toNumber(row.minTemperatureC),
  maxTemperatureC: toNumber(row.maxTemperatureC),
  maxRelativeHumidityPercent: toNumber(row.maxRelativeHumidityPercent),
});

export const toAisle = (row: AisleWithCreator): Aisle => ({
  ...storageFields(row),
  aisleCode: row.aisleCode,
  zoneId: row.zoneId,
  traversalSequence: row.traversalSequence,
});

export const toRack = (row: RackWithCreator): Rack => ({
  ...storageFields(row),
  rackCode: row.rackCode,
  aisleId: row.aisleId,
  zoneId: row.zoneId,
  maxLoadKg: toNumber(row.maxLoadKg),
});

export const toShelf = (row: ShelfWithCreator): Shelf => ({
  ...storageFields(row),
  shelfCode: row.shelfCode,
  rackId: row.rackId,
  aisleId: row.aisleId,
  zoneId: row.zoneId,
  levelNumber: row.levelNumber,
  heightFromFloorMm: row.heightFromFloorMm,
  maxLoadKg: toNumber(row.maxLoadKg),
});

export const toBin = (row: BinWithCreator): Bin => ({
  ...storageFields(row),
  binCode: row.binCode,
  shelfId: row.shelfId,
  rackId: row.rackId,
  aisleId: row.aisleId,
  zoneId: row.zoneId,
  lengthMm: row.lengthMm,
  widthMm: row.widthMm,
  heightMm: row.heightMm,
  allowsMixedItems: row.allowsMixedItems,
  isSystemDefault: row.isSystemDefault,
  purpose: row.purpose,
});
