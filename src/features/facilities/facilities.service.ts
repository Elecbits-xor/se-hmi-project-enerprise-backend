import createError from 'http-errors';
import { toPlant, toPlantSummary, toWarehouse } from './facilities.dto.js';
import { facilitiesConflictOf } from './facilities.repository.js';
import type {
  FacilitiesConflict,
  FacilitiesRepository,
  UnattachableWarehouse,
} from './facilities.repository.js';
import type {
  CreatePlantInput,
  CreateWarehouseInput,
  ListPlantsQuery,
  ListWarehousesQuery,
  UpdatePlantInput,
  UpdateWarehouseInput,
} from './facilities.schema.js';
import type { Plant, PlantList, Warehouse, WarehouseList } from './facilities.types.js';

/**
 * Facilities business logic — the org's sites and the buildings in them. Factory function
 * + DI (no classes); row -> response mapping lives in the DTO module, so this file is
 * rules + orchestration.
 *
 * Two rules recur and are worth stating once:
 *
 * 1. Every id a request body references — an address, a membership, a plant — is proved to
 *    belong to the CALLER'S org before it is written. The foreign keys prove such a row
 *    exists, not that it is this tenant's, so without these checks a site could be labelled
 *    with another company's address or handed to their employee. A referenced row the org
 *    does not own is a 404 with a code naming which one, never a 403: the endpoint must not
 *    confirm that a row it will not show exists somewhere else.
 * 2. Nothing is ever deleted, so `disabled` is retirement. Retiring does not cascade — a
 *    plant can be closed while its buildings are wound down, and the list's live-building
 *    count is what tells an operator what is still standing — but nothing NEW may be
 *    attached to something retired, which is a 409.
 */
export const createFacilitiesService = (deps: { repo: FacilitiesRepository }) => {
  const { repo } = deps;

  /** Prove an address belongs to this org before a facility points at it. */
  const assertAddress = async (orgId: string, addressId: string): Promise<void> => {
    if (!(await repo.addressExists(orgId, addressId))) {
      throw createError(404, 'Address not found', { code: 'ADDRESS_NOT_FOUND' });
    }
  };

  /** The same for a membership named as a manager. */
  const assertMembership = async (orgId: string, membershipId: string): Promise<void> => {
    if (!(await repo.membershipExists(orgId, membershipId))) {
      throw createError(404, 'Membership not found', { code: 'MEMBERSHIP_NOT_FOUND' });
    }
  };

  /**
   * The site a building is being attached to: this org's, and still in service. A disabled
   * plant is one being wound down, so accepting a new building into it would create work at
   * a site somebody has already declared closed.
   */
  const assertAttachablePlant = async (orgId: string, plantId: string): Promise<void> => {
    const plant = await repo.findPlantById(orgId, plantId);
    if (!plant) throw createError(404, 'Plant not found', { code: 'PLANT_NOT_FOUND' });
    if (plant.status === 'disabled') {
      throw createError(409, 'This plant is disabled', { code: 'PLANT_DISABLED' });
    }
  };

  // --- Plants ---------------------------------------------------------------

  /** A site the caller's org owns. */
  const getPlant = async (orgId: string, id: string): Promise<Plant> => {
    const row = await repo.findPlantById(orgId, id);
    if (!row) throw createError(404, 'Plant not found', { code: 'PLANT_NOT_FOUND' });
    return toPlant(row);
  };

  /**
   * Create a site, optionally taking existing buildings onto it. The code is not passed down
   * — the repository allocates it from the org's counter inside the create transaction, so it
   * can neither be supplied nor collided with from here.
   *
   * `warehouseIds` is NOT validated here the way an address or a manager is, and that is
   * deliberate: whether a building can be attached depends on whether anyone else is
   * attaching it at the same moment, so the question is only answerable while holding the
   * row. The repository asks it inside the transaction and reports back which ids failed and
   * why; this service's job is to turn that into the right status.
   */
  const createPlant = async (
    input: CreatePlantInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Plant> => {
    if (input.addressId) await assertAddress(ctx.orgId, input.addressId);
    if (input.managerMembershipId) {
      await assertMembership(ctx.orgId, input.managerMembershipId);
    }

    // The same building named twice is one attachment, not a mistake worth a 400.
    const warehouseIds = [...new Set(input.warehouseIds ?? [])];

    const creation = await withConflict(() =>
      repo.createPlant(
        {
          orgId: ctx.orgId,
          name: input.name,
          addressId: input.addressId,
          timezone: input.timezone,
          managerMembershipId: input.managerMembershipId,
          note: input.note,
          createdByMembershipId: ctx.membershipId,
        },
        warehouseIds,
      ),
    );

    if (creation.outcome === 'unattachable_warehouses') {
      throw unattachableError(creation.warehouses);
    }

    // Re-read rather than shaping the INSERT's own row: the response reports the manager and
    // the creator as { id, name }, and a name exists only once membership -> user is joined,
    // which a `returning()` cannot do. One read keeps a single path building this response,
    // so create and get cannot drift into describing the same site differently.
    return getPlant(ctx.orgId, creation.plant.id);
  };

  /** A page of the org's sites, newest first by default. */
  const listPlants = async (
    orgId: string,
    query: ListPlantsQuery,
  ): Promise<PlantList> => {
    const { search, status, sort, limit, offset } = query;
    const { rows, total } = await repo.listPlants(orgId, {
      search,
      status,
      sort,
      limit,
      offset,
    });
    return { plants: rows.map(toPlantSummary), pagination: { total, limit, offset } };
  };

  /**
   * Edit a site, including retiring it. `status: 'disabled'` is allowed with live buildings
   * still inside: closing a site is a decision taken before the last pallet leaves it, and
   * refusing until the geography beneath is empty would force an operator to dismantle it
   * bottom-up in one sitting. What retirement does stop is anything new arriving (see
   * assertAttachablePlant).
   */
  const updatePlant = async (
    orgId: string,
    id: string,
    input: UpdatePlantInput,
  ): Promise<Plant> => {
    // Validated only when a value is actually supplied: `null` clears the link and needs no
    // owner check, and `undefined` means the field was not in the body at all.
    if (input.addressId) await assertAddress(orgId, input.addressId);
    if (input.managerMembershipId) {
      await assertMembership(orgId, input.managerMembershipId);
    }

    const row = await withConflict(() => repo.updatePlant(orgId, id, input));
    if (!row) throw createError(404, 'Plant not found', { code: 'PLANT_NOT_FOUND' });

    // Re-read for the joined names — same reason as createPlant.
    return getPlant(orgId, id);
  };

  // --- Warehouses -----------------------------------------------------------

  const getWarehouse = async (orgId: string, id: string): Promise<Warehouse> => {
    const row = await repo.findWarehouseById(orgId, id);
    if (!row) {
      throw createError(404, 'Warehouse not found', { code: 'WAREHOUSE_NOT_FOUND' });
    }
    return toWarehouse(row);
  };

  /**
   * Create a building. Without a `plantId` it stands on no site of ours — a 3PL, bonded or
   * rented offsite store — which is a legitimate building, not an incomplete one.
   */
  const createWarehouse = async (
    input: CreateWarehouseInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Warehouse> => {
    if (input.plantId) await assertAttachablePlant(ctx.orgId, input.plantId);
    if (input.addressId) await assertAddress(ctx.orgId, input.addressId);
    if (input.managerMembershipId) {
      await assertMembership(ctx.orgId, input.managerMembershipId);
    }

    const warehouse = await withConflict(() =>
      repo.createWarehouse({
        orgId: ctx.orgId,
        plantId: input.plantId,
        name: input.name,
        addressId: input.addressId,
        managerMembershipId: input.managerMembershipId,
        note: input.note,
        createdByMembershipId: ctx.membershipId,
      }),
    );

    return getWarehouse(ctx.orgId, warehouse.id);
  };

  const listWarehouses = async (
    orgId: string,
    query: ListWarehousesQuery,
  ): Promise<WarehouseList> => {
    const { search, status, plantId, sort, limit, offset } = query;
    const { rows, total } = await repo.listWarehouses(orgId, {
      search,
      status,
      plantId,
      sort,
      limit,
      offset,
    });
    return {
      warehouses: rows.map(toWarehouse),
      pagination: { total, limit, offset },
    };
  };

  /**
   * Edit a building, including moving it between sites. A move is treated as an attachment,
   * so the destination must be live; `plantId: null` detaches it into an offsite building
   * and needs no destination at all.
   */
  const updateWarehouse = async (
    orgId: string,
    id: string,
    input: UpdateWarehouseInput,
  ): Promise<Warehouse> => {
    if (input.plantId) await assertAttachablePlant(orgId, input.plantId);
    if (input.addressId) await assertAddress(orgId, input.addressId);
    if (input.managerMembershipId) {
      await assertMembership(orgId, input.managerMembershipId);
    }

    const row = await withConflict(() => repo.updateWarehouse(orgId, id, input));
    if (!row) {
      throw createError(404, 'Warehouse not found', { code: 'WAREHOUSE_NOT_FOUND' });
    }

    return getWarehouse(orgId, id);
  };

  return {
    createPlant,
    listPlants,
    getPlant,
    updatePlant,
    createWarehouse,
    listWarehouses,
    getWarehouse,
    updateWarehouse,
  };
};

/**
 * What the caller is told for each reason a building cannot be taken onto a new site. A
 * missing building is the 404 rule 1 above describes; the other two are 409s, because the
 * building exists and is this org's — it is its current state that refuses.
 */
const UNATTACHABLE_RESPONSES: Record<
  UnattachableWarehouse['reason'],
  { status: number; message: string; code: string }
> = {
  not_found: {
    status: 404,
    message: 'Warehouse not found',
    code: 'WAREHOUSE_NOT_FOUND',
  },
  disabled: {
    status: 409,
    message: 'That warehouse is disabled',
    code: 'WAREHOUSE_DISABLED',
  },
  already_on_plant: {
    status: 409,
    message: 'That warehouse already belongs to a plant',
    code: 'WAREHOUSE_ALREADY_ON_PLANT',
  },
};

/**
 * Which reason decides the status when one request fails for several: an id that names
 * nothing comes first, because a wrong id is a more basic mistake than a real building in the
 * wrong state, and a client shown a 409 for it would go looking for a state to fix.
 */
const UNATTACHABLE_PRECEDENCE = ['not_found', 'disabled', 'already_on_plant'] as const;

/**
 * Refuse the whole create, listing EVERY building that cannot be taken on rather than the
 * first one. A response carries one status and one message, but `details` carries the list —
 * a form that linked six buildings can then mark all of the bad rows at once, instead of the
 * caller retrying six times to discover them one at a time.
 */
const unattachableError = (unattachable: UnattachableWarehouse[]): never => {
  const reasons = new Set(unattachable.map((warehouse) => warehouse.reason));
  const worst =
    UNATTACHABLE_PRECEDENCE.find((reason) => reasons.has(reason)) ??
    unattachable[0].reason;

  const { status, message, code } = UNATTACHABLE_RESPONSES[worst];
  throw createError(status, message, { code, details: { warehouses: unattachable } });
};

/** What the caller is told for each uniqueness rule the DB can reject a write on. */
const CONFLICT_RESPONSES: Record<FacilitiesConflict, { message: string; code: string }> =
  {
    plantCode: {
      message: 'That plant code is already in use',
      code: 'PLANT_CODE_EXISTS',
    },
    warehouseCode: {
      message: 'That warehouse code is already in use',
      code: 'WAREHOUSE_CODE_EXISTS',
    },
  };

/**
 * Run a repository write, turning a uniqueness collision into a 409 that names WHICH
 * identity collided rather than one opaque conflict.
 *
 * The translation lives here because choosing the status a client sees is a business
 * decision; the repository only reports which rule the database rejected. Anything that is
 * not one of those rules is re-thrown untouched — a genuine failure must not be dressed up
 * as a 409.
 */
const withConflict = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    const conflict = facilitiesConflictOf(err);
    if (!conflict) throw err;

    const { message, code } = CONFLICT_RESPONSES[conflict];
    throw createError(409, message, { code });
  }
};

export type FacilitiesService = ReturnType<typeof createFacilitiesService>;
