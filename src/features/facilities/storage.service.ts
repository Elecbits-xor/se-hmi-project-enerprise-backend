import createError from 'http-errors';
import { toAisle, toBin, toRack, toShelf, toZone } from './storage.dto.js';
import { storageConflictOf } from './storage.repository.js';
import type { StorageConflict, StorageRepository } from './storage.repository.js';
import type {
  CreateAisleInput,
  CreateBinInput,
  CreateRackInput,
  CreateShelfInput,
  CreateZoneInput,
  ListAislesQuery,
  ListBinsQuery,
  ListRacksQuery,
  ListShelvesQuery,
  ListZonesQuery,
  UpdateAisleInput,
  UpdateBinInput,
  UpdateRackInput,
  UpdateShelfInput,
  UpdateZoneInput,
} from './storage.schema.js';
import type {
  Aisle,
  AisleList,
  Bin,
  BinList,
  Rack,
  RackList,
  Shelf,
  ShelfList,
  Zone,
  ZoneList,
} from './storage.types.js';

/**
 * Business logic for the storage grid: zone → aisle → rack → shelf → bin. Factory function +
 * DI (no classes); row -> response mapping lives in the DTO module, so this file is rules +
 * orchestration.
 *
 * Four rules run through all five levels:
 *
 * 1. **The building must be this org's and still in service.** Adding storage to a warehouse
 *    somebody has retired is work at a site already being wound down, so it is a 409.
 * 2. **A named parent must be this org's, active, and in the SAME building.** The composite
 *    foreign keys prove tenancy; nothing in the database stops a bin in warehouse A naming a
 *    shelf in warehouse B, and that row would answer "where is this" two different ways.
 * 3. **Re-parenting replaces the whole parent reference.** Sending any ancestor field clears
 *    the ones omitted, because the at-most-one check rejects the intermediate state a
 *    two-request move would pass through.
 * 4. **Retirement does not cascade.** Disabling a zone leaves its aisles and bins as they
 *    are — stock is still physically in them — and what it stops is anything NEW being
 *    attached underneath.
 */
export const createStorageService = (deps: { repo: StorageRepository }) => {
  const { repo } = deps;

  /** The building a new location is being put into: this org's, and still in service. */
  const assertAttachableWarehouse = async (
    orgId: string,
    warehouseId: string,
  ): Promise<void> => {
    const warehouse = await repo.findWarehouse(orgId, warehouseId);
    if (!warehouse) {
      throw createError(404, 'Warehouse not found', { code: 'WAREHOUSE_NOT_FOUND' });
    }
    if (warehouse.status === 'disabled') {
      throw createError(409, 'This warehouse is disabled', {
        code: 'WAREHOUSE_DISABLED',
      });
    }
  };

  /** How each parent level is looked up, keyed by what a caller would call it. */
  const PARENT_LOOKUPS = {
    zone: repo.findZoneRef,
    aisle: repo.findAisleRef,
    rack: repo.findRackRef,
    shelf: repo.findShelfRef,
  } as const;

  type ParentKind = keyof typeof PARENT_LOOKUPS;

  /**
   * Prove a named parent can hold this row: it exists in the org (404), it is still in service
   * (409), and it stands in the same building (409). The last check is the one no constraint
   * can make — `bins_shelf_fk` pairs the shelf with the org, not with the warehouse — and
   * without it a bin could be filed under a shelf in a different building entirely.
   */
  const assertParent = async (
    orgId: string,
    warehouseId: string,
    kind: ParentKind,
    parentId: string,
  ): Promise<void> => {
    const parent = await PARENT_LOOKUPS[kind](orgId, parentId);
    const upper = kind.toUpperCase();
    if (!parent) {
      throw createError(404, `${titleCase(kind)} not found`, {
        code: `${upper}_NOT_FOUND`,
      });
    }
    if (parent.status === 'disabled') {
      throw createError(409, `That ${kind} is disabled`, { code: `${upper}_DISABLED` });
    }
    if (parent.warehouseId !== warehouseId) {
      throw createError(409, `That ${kind} is in a different warehouse`, {
        code: 'PARENT_IN_OTHER_WAREHOUSE',
      });
    }
  };

  // --- Zones ----------------------------------------------------------------

  const getZone = async (orgId: string, id: string): Promise<Zone> => {
    const row = await repo.findZoneById(orgId, id);
    if (!row) throw createError(404, 'Zone not found', { code: 'ZONE_NOT_FOUND' });
    return toZone(row);
  };

  const createZone = async (
    input: CreateZoneInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Zone> => {
    await assertAttachableWarehouse(ctx.orgId, input.warehouseId);

    const zone = await withConflict(() =>
      repo.createZone({
        orgId: ctx.orgId,
        warehouseId: input.warehouseId,
        name: input.name,
        isEsdProtected: input.isEsdProtected,
        minTemperatureC: numericColumn(input.minTemperatureC),
        maxTemperatureC: numericColumn(input.maxTemperatureC),
        maxRelativeHumidityPercent: numericColumn(input.maxRelativeHumidityPercent),
        createdByMembershipId: ctx.membershipId,
      }),
    );

    // Re-read rather than shaping the INSERT's own row: the response reports the creator as
    // { id, name }, and the name exists only once membership -> user is joined, which a
    // `returning()` cannot do. One read keeps a single path building this response, so create
    // and get cannot drift into describing the same location differently.
    return getZone(ctx.orgId, zone.id);
  };

  const listZones = async (orgId: string, query: ListZonesQuery): Promise<ZoneList> => {
    const { search, status, warehouseId, sort, limit, offset } = query;
    const { rows, total } = await repo.listZones(orgId, {
      search,
      status,
      warehouseId,
      sort,
      limit,
      offset,
    });
    return { zones: rows.map(toZone), pagination: { total, limit, offset } };
  };

  const updateZone = async (
    orgId: string,
    id: string,
    input: UpdateZoneInput,
  ): Promise<Zone> => {
    const row = await withConflict(() =>
      repo.updateZone(orgId, id, {
        name: input.name,
        isEsdProtected: input.isEsdProtected,
        minTemperatureC: numericColumn(input.minTemperatureC),
        maxTemperatureC: numericColumn(input.maxTemperatureC),
        maxRelativeHumidityPercent: numericColumn(input.maxRelativeHumidityPercent),
        status: input.status,
      }),
    );
    if (!row) throw createError(404, 'Zone not found', { code: 'ZONE_NOT_FOUND' });

    return getZone(orgId, id);
  };

  // --- Aisles ---------------------------------------------------------------

  const getAisle = async (orgId: string, id: string): Promise<Aisle> => {
    const row = await repo.findAisleById(orgId, id);
    if (!row) throw createError(404, 'Aisle not found', { code: 'AISLE_NOT_FOUND' });
    return toAisle(row);
  };

  const createAisle = async (
    input: CreateAisleInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Aisle> => {
    await assertAttachableWarehouse(ctx.orgId, input.warehouseId);
    if (input.zoneId) {
      await assertParent(ctx.orgId, input.warehouseId, 'zone', input.zoneId);
    }

    const aisle = await withConflict(() =>
      repo.createAisle({
        orgId: ctx.orgId,
        warehouseId: input.warehouseId,
        zoneId: input.zoneId,
        name: input.name,
        traversalSequence: input.traversalSequence,
        createdByMembershipId: ctx.membershipId,
      }),
    );

    return getAisle(ctx.orgId, aisle.id);
  };

  const listAisles = async (
    orgId: string,
    query: ListAislesQuery,
  ): Promise<AisleList> => {
    const { search, status, warehouseId, zoneId, sort, limit, offset } = query;
    const { rows, total } = await repo.listAisles(orgId, {
      search,
      status,
      warehouseId,
      zoneId,
      sort,
      limit,
      offset,
    });
    return { aisles: rows.map(toAisle), pagination: { total, limit, offset } };
  };

  const updateAisle = async (
    orgId: string,
    id: string,
    input: UpdateAisleInput,
  ): Promise<Aisle> => {
    // Read first: a re-parent has to be checked against the building this aisle is already in,
    // which only the stored row knows (`warehouseId` is not editable).
    const existing = await repo.findAisleById(orgId, id);
    if (!existing) throw createError(404, 'Aisle not found', { code: 'AISLE_NOT_FOUND' });

    if (input.zoneId) {
      await assertParent(orgId, existing.warehouseId, 'zone', input.zoneId);
    }

    await withConflict(() =>
      repo.updateAisle(orgId, id, {
        name: input.name,
        zoneId: input.zoneId,
        traversalSequence: input.traversalSequence,
        status: input.status,
      }),
    );

    return getAisle(orgId, id);
  };

  // --- Racks ----------------------------------------------------------------

  const getRack = async (orgId: string, id: string): Promise<Rack> => {
    const row = await repo.findRackById(orgId, id);
    if (!row) throw createError(404, 'Rack not found', { code: 'RACK_NOT_FOUND' });
    return toRack(row);
  };

  const createRack = async (
    input: CreateRackInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Rack> => {
    await assertAttachableWarehouse(ctx.orgId, input.warehouseId);
    if (input.aisleId) {
      await assertParent(ctx.orgId, input.warehouseId, 'aisle', input.aisleId);
    }
    if (input.zoneId) {
      await assertParent(ctx.orgId, input.warehouseId, 'zone', input.zoneId);
    }

    const rack = await withConflict(() =>
      repo.createRack({
        orgId: ctx.orgId,
        warehouseId: input.warehouseId,
        aisleId: input.aisleId,
        zoneId: input.zoneId,
        name: input.name,
        maxLoadKg: numericColumn(input.maxLoadKg),
        createdByMembershipId: ctx.membershipId,
      }),
    );

    return getRack(ctx.orgId, rack.id);
  };

  const listRacks = async (orgId: string, query: ListRacksQuery): Promise<RackList> => {
    const { search, status, warehouseId, aisleId, zoneId, sort, limit, offset } = query;
    const { rows, total } = await repo.listRacks(orgId, {
      search,
      status,
      warehouseId,
      aisleId,
      zoneId,
      sort,
      limit,
      offset,
    });
    return { racks: rows.map(toRack), pagination: { total, limit, offset } };
  };

  const updateRack = async (
    orgId: string,
    id: string,
    input: UpdateRackInput,
  ): Promise<Rack> => {
    const existing = await repo.findRackById(orgId, id);
    if (!existing) throw createError(404, 'Rack not found', { code: 'RACK_NOT_FOUND' });

    // Whole-reference replacement (rule 3): naming one ancestor clears the other, so a rack
    // moved from a zone to an aisle is one request rather than two.
    const parents = reparent(input, ['aisleId', 'zoneId']);
    if (parents.aisleId) {
      await assertParent(orgId, existing.warehouseId, 'aisle', parents.aisleId);
    }
    if (parents.zoneId) {
      await assertParent(orgId, existing.warehouseId, 'zone', parents.zoneId);
    }

    await withConflict(() =>
      repo.updateRack(orgId, id, {
        name: input.name,
        ...parents,
        maxLoadKg: numericColumn(input.maxLoadKg),
        status: input.status,
      }),
    );

    return getRack(orgId, id);
  };

  // --- Shelves --------------------------------------------------------------

  const getShelf = async (orgId: string, id: string): Promise<Shelf> => {
    const row = await repo.findShelfById(orgId, id);
    if (!row) throw createError(404, 'Shelf not found', { code: 'SHELF_NOT_FOUND' });
    return toShelf(row);
  };

  const createShelf = async (
    input: CreateShelfInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Shelf> => {
    await assertAttachableWarehouse(ctx.orgId, input.warehouseId);
    if (input.rackId) {
      await assertParent(ctx.orgId, input.warehouseId, 'rack', input.rackId);
    }
    if (input.aisleId) {
      await assertParent(ctx.orgId, input.warehouseId, 'aisle', input.aisleId);
    }
    if (input.zoneId) {
      await assertParent(ctx.orgId, input.warehouseId, 'zone', input.zoneId);
    }

    const shelf = await withConflict(() =>
      repo.createShelf({
        orgId: ctx.orgId,
        warehouseId: input.warehouseId,
        rackId: input.rackId,
        aisleId: input.aisleId,
        zoneId: input.zoneId,
        name: input.name,
        levelNumber: input.levelNumber,
        heightFromFloorMm: input.heightFromFloorMm,
        maxLoadKg: numericColumn(input.maxLoadKg),
        createdByMembershipId: ctx.membershipId,
      }),
    );

    return getShelf(ctx.orgId, shelf.id);
  };

  const listShelves = async (
    orgId: string,
    query: ListShelvesQuery,
  ): Promise<ShelfList> => {
    const { search, status, warehouseId, rackId, aisleId, zoneId, sort, limit, offset } =
      query;
    const { rows, total } = await repo.listShelves(orgId, {
      search,
      status,
      warehouseId,
      rackId,
      aisleId,
      zoneId,
      sort,
      limit,
      offset,
    });
    return { shelves: rows.map(toShelf), pagination: { total, limit, offset } };
  };

  const updateShelf = async (
    orgId: string,
    id: string,
    input: UpdateShelfInput,
  ): Promise<Shelf> => {
    const existing = await repo.findShelfById(orgId, id);
    if (!existing) throw createError(404, 'Shelf not found', { code: 'SHELF_NOT_FOUND' });

    const parents = reparent(input, ['rackId', 'aisleId', 'zoneId']);
    if (parents.rackId) {
      await assertParent(orgId, existing.warehouseId, 'rack', parents.rackId);
    }
    if (parents.aisleId) {
      await assertParent(orgId, existing.warehouseId, 'aisle', parents.aisleId);
    }
    if (parents.zoneId) {
      await assertParent(orgId, existing.warehouseId, 'zone', parents.zoneId);
    }

    await withConflict(() =>
      repo.updateShelf(orgId, id, {
        name: input.name,
        ...parents,
        levelNumber: input.levelNumber,
        heightFromFloorMm: input.heightFromFloorMm,
        maxLoadKg: numericColumn(input.maxLoadKg),
        status: input.status,
      }),
    );

    return getShelf(orgId, id);
  };

  // --- Bins -----------------------------------------------------------------

  const getBin = async (orgId: string, id: string): Promise<Bin> => {
    const row = await repo.findBinById(orgId, id);
    if (!row) throw createError(404, 'Bin not found', { code: 'BIN_NOT_FOUND' });
    return toBin(row);
  };

  const createBin = async (
    input: CreateBinInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Bin> => {
    await assertAttachableWarehouse(ctx.orgId, input.warehouseId);
    if (input.shelfId) {
      await assertParent(ctx.orgId, input.warehouseId, 'shelf', input.shelfId);
    }
    if (input.rackId) {
      await assertParent(ctx.orgId, input.warehouseId, 'rack', input.rackId);
    }
    if (input.aisleId) {
      await assertParent(ctx.orgId, input.warehouseId, 'aisle', input.aisleId);
    }
    if (input.zoneId) {
      await assertParent(ctx.orgId, input.warehouseId, 'zone', input.zoneId);
    }

    const bin = await withConflict(() =>
      repo.createBin({
        orgId: ctx.orgId,
        warehouseId: input.warehouseId,
        shelfId: input.shelfId,
        rackId: input.rackId,
        aisleId: input.aisleId,
        zoneId: input.zoneId,
        name: input.name,
        purpose: input.purpose,
        lengthMm: input.lengthMm,
        widthMm: input.widthMm,
        heightMm: input.heightMm,
        allowsMixedItems: input.allowsMixedItems,
        createdByMembershipId: ctx.membershipId,
      }),
    );

    return getBin(ctx.orgId, bin.id);
  };

  const listBins = async (orgId: string, query: ListBinsQuery): Promise<BinList> => {
    const {
      search,
      status,
      warehouseId,
      shelfId,
      rackId,
      aisleId,
      zoneId,
      sort,
      limit,
      offset,
    } = query;
    const { rows, total } = await repo.listBins(orgId, {
      search,
      status,
      warehouseId,
      shelfId,
      rackId,
      aisleId,
      zoneId,
      sort,
      limit,
      offset,
    });
    return { bins: rows.map(toBin), pagination: { total, limit, offset } };
  };

  const updateBin = async (
    orgId: string,
    id: string,
    input: UpdateBinInput,
  ): Promise<Bin> => {
    const existing = await repo.findBinById(orgId, id);
    if (!existing) throw createError(404, 'Bin not found', { code: 'BIN_NOT_FOUND' });

    const parents = reparent(input, ['shelfId', 'rackId', 'aisleId', 'zoneId']);
    if (parents.shelfId) {
      await assertParent(orgId, existing.warehouseId, 'shelf', parents.shelfId);
    }
    if (parents.rackId) {
      await assertParent(orgId, existing.warehouseId, 'rack', parents.rackId);
    }
    if (parents.aisleId) {
      await assertParent(orgId, existing.warehouseId, 'aisle', parents.aisleId);
    }
    if (parents.zoneId) {
      await assertParent(orgId, existing.warehouseId, 'zone', parents.zoneId);
    }

    await withConflict(() =>
      repo.updateBin(orgId, id, {
        name: input.name,
        ...parents,
        // `undefined` leaves it alone; `null` clears it back to plain storage.
        ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
        lengthMm: input.lengthMm,
        widthMm: input.widthMm,
        heightMm: input.heightMm,
        allowsMixedItems: input.allowsMixedItems,
        status: input.status,
      }),
    );

    return getBin(orgId, id);
  };

  return {
    createZone,
    listZones,
    getZone,
    updateZone,
    createAisle,
    listAisles,
    getAisle,
    updateAisle,
    createRack,
    listRacks,
    getRack,
    updateRack,
    createShelf,
    listShelves,
    getShelf,
    updateShelf,
    createBin,
    listBins,
    getBin,
    updateBin,
  };
};

/**
 * The ancestor columns an update should write, given the ancestor fields it sent.
 *
 * Mentioning any one of them re-parents the row, so every OTHER ancestor column is explicitly
 * cleared: `{ rackId }` on a zone-parented shelf means "it now hangs off that rack", and
 * leaving `zoneId` in place would make the row claim two positions — which the database's
 * at-most-one check rejects outright. Mentioning none returns all of them as `undefined`,
 * which the update layer skips, so an edit to a name or a load rating never disturbs where the
 * row sits.
 */
const reparent = <K extends string>(
  input: Partial<Record<K, string | null>>,
  keys: readonly K[],
): Record<K, string | null | undefined> => {
  const touched = keys.some((key) => key in input);
  return Object.fromEntries(
    keys.map((key) => [key, touched ? (input[key] ?? null) : undefined]),
  ) as Record<K, string | null | undefined>;
};

/**
 * A validated number for a `numeric` column, which the driver expects as a string. `undefined`
 * and `null` pass through untouched: one means "the request did not mention this field" and the
 * other "clear it", and collapsing them would turn every unrelated edit into a wipe.
 *
 * Two decimals because that is the column's scale, and the schemas reject a third — so this
 * formats, it never rounds.
 */
const numericColumn = (value: number | null | undefined): string | null | undefined =>
  value == null ? value : value.toFixed(2);

/** 'zone' -> 'Zone', for the one-per-level messages assertParent builds. */
const titleCase = (word: string): string => word[0].toUpperCase() + word.slice(1);

/** What the caller is told for each rule the database can reject a write on. */
const CONFLICT_RESPONSES: Record<StorageConflict, { message: string; code: string }> = {
  zoneCode: { message: 'That zone code is already in use', code: 'ZONE_CODE_EXISTS' },
  aisleCode: { message: 'That aisle code is already in use', code: 'AISLE_CODE_EXISTS' },
  rackCode: { message: 'That rack code is already in use', code: 'RACK_CODE_EXISTS' },
  shelfCode: { message: 'That shelf code is already in use', code: 'SHELF_CODE_EXISTS' },
  binCode: { message: 'That bin code is already in use', code: 'BIN_CODE_EXISTS' },
  // Reachable only on an update that sends one end of the band: the other end is already in
  // the row, so the database is the only place that sees both.
  temperatureBand: {
    message: 'Min temperature (°C) must not exceed max temperature (°C)',
    code: 'ZONE_TEMPERATURE_BAND_INVALID',
  },
  oneParent: {
    message: 'A storage location may name at most one parent',
    code: 'STORAGE_PARENT_CONFLICT',
  },
};

/**
 * Run a repository write, turning a rule the database rejected into a 409 that names WHICH one
 * rather than one opaque conflict.
 *
 * The translation lives here because choosing the status a client sees is a business decision;
 * the repository only reports which constraint fired. Anything that is not one of those rules
 * is re-thrown untouched — a genuine failure must not be dressed up as a 409.
 */
const withConflict = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    const conflict = storageConflictOf(err);
    if (!conflict) throw err;

    const { message, code } = CONFLICT_RESPONSES[conflict];
    throw createError(409, message, { code });
  }
};

export type StorageService = ReturnType<typeof createStorageService>;
