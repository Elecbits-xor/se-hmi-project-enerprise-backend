import createError from 'http-errors';
import { toContainer } from './containers.dto.js';
import { containerConflictOf } from './containers.repository.js';
import type { ContainerConflict, ContainerRepository } from './containers.repository.js';
import type {
  CreateContainerInput,
  ListContainersQuery,
  UpdateContainerInput,
} from './containers.schema.js';
import type { Container, ContainerList } from './containers.types.js';

/**
 * Business logic for containers — the movable carriers material sits in. Factory function + DI (no
 * classes); row -> response mapping lives in the DTO module, so this file is rules +
 * orchestration.
 *
 * Four rules run through it:
 *
 * 1. **A bin a carrier is parked in must be this org's and still in service.** The composite
 *    foreign key proves tenancy; nothing in the database refuses a RETIRED bin, and putting a tray
 *    into a location being dismantled is work in the wrong place.
 * 2. **A capacity's unit must be a live unit.** `uoms` is platform-wide, so the check is by id
 *    alone — there is no per-org list to miss.
 * 3. **The form a carrier is must be a live form.** Same shape as the unit check and for the same
 *    reason: `packagings` is platform-wide. The foreign key already refuses an id that names
 *    nothing, but a DISABLED form is a valid row the platform has stopped offering, and the
 *    database has no opinion about it — so registering new carriers as a form nobody should be
 *    choosing any more is refused here.
 * 4. **Retirement does not cascade and never deletes.** A cracked tray is `disabled`, with the
 *    reason in `note`; receiving history names the carrier material arrived in forever.
 */
export const createContainerService = (deps: { repo: ContainerRepository }) => {
  const { repo } = deps;

  /** The bin a carrier is being parked in: this org's, and still in service. */
  const assertAttachableBin = async (orgId: string, binId: string): Promise<void> => {
    const bin = await repo.findBinRef(orgId, binId);
    if (!bin) throw createError(404, 'Bin not found', { code: 'BIN_NOT_FOUND' });
    if (bin.status === 'disabled') {
      throw createError(409, 'This bin is disabled', { code: 'BIN_DISABLED' });
    }
  };

  /** The unit a capacity is stated in: a real unit, and one still in use. */
  const assertUsableUom = async (uomId: string): Promise<void> => {
    const uom = await repo.findUomRef(uomId);
    if (!uom)
      throw createError(404, 'Unit of measure not found', { code: 'UOM_NOT_FOUND' });
    if (uom.status === 'disabled') {
      throw createError(409, 'This unit of measure is disabled', {
        code: 'UOM_DISABLED',
      });
    }
  };

  /**
   * The form the carrier is: a real `packagings` row, and one the platform still offers.
   *
   * The 404 is belt and braces — the foreign key would refuse an unknown id anyway — but it refuses
   * it as a 404 naming the field instead of as the 500 a raw constraint violation becomes.
   */
  const assertUsablePackaging = async (packagingId: string): Promise<void> => {
    const packaging = await repo.findPackagingRef(packagingId);
    if (!packaging) {
      throw createError(404, 'Container type not found', {
        code: 'CONTAINER_TYPE_NOT_FOUND',
      });
    }
    if (packaging.status === 'disabled') {
      throw createError(409, 'This container type is disabled', {
        code: 'CONTAINER_TYPE_DISABLED',
      });
    }
  };

  const getContainer = async (orgId: string, id: string): Promise<Container> => {
    const row = await repo.findContainerById(orgId, id);
    if (!row) {
      throw createError(404, 'Container not found', { code: 'CONTAINER_NOT_FOUND' });
    }
    return toContainer(row);
  };

  const createContainer = async (
    input: CreateContainerInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Container> => {
    await assertUsablePackaging(input.containerTypeId);
    if (input.currentBinId) await assertAttachableBin(ctx.orgId, input.currentBinId);
    if (input.capacityUomId) await assertUsableUom(input.capacityUomId);

    const container = await withConflict(() =>
      repo.createContainer({
        orgId: ctx.orgId,
        containerTypeId: input.containerTypeId,
        name: input.name,
        currentBinId: input.currentBinId,
        capacityQuantity: numericColumn(input.capacityQuantity),
        capacityUomId: input.capacityUomId,
        isEsdProtected: input.isEsdProtected,
        allowsMixedItems: input.allowsMixedItems,
        note: input.note,
        createdByMembershipId: ctx.membershipId,
      }),
    );

    // Re-read rather than shaping the INSERT's own row: the response carries the creator's name,
    // the bin's code and the unit's symbol, none of which a `returning()` can join. One read keeps
    // a single path building this response, so create and get cannot drift into describing the
    // same carrier differently.
    return getContainer(ctx.orgId, container.id);
  };

  const listContainers = async (
    orgId: string,
    query: ListContainersQuery,
  ): Promise<ContainerList> => {
    const {
      search,
      status,
      containerTypeId,
      currentBinId,
      warehouseId,
      unassigned,
      sort,
      limit,
      offset,
    } = query;

    const { rows, total } = await repo.listContainers(orgId, {
      search,
      status,
      containerTypeId,
      currentBinId,
      warehouseId,
      // A query string carries text; the repository takes the question as a boolean, and
      // `undefined` has to stay "the caller did not ask" rather than becoming "false".
      unassigned: unassigned === undefined ? undefined : unassigned === 'true',
      sort,
      limit,
      offset,
    });

    return { containers: rows.map(toContainer), pagination: { total, limit, offset } };
  };

  const updateContainer = async (
    orgId: string,
    id: string,
    input: UpdateContainerInput,
  ): Promise<Container> => {
    const existing = await repo.findContainerById(orgId, id);
    if (!existing) {
      throw createError(404, 'Container not found', { code: 'CONTAINER_NOT_FOUND' });
    }

    if (input.containerTypeId) await assertUsablePackaging(input.containerTypeId);
    if (input.currentBinId) await assertAttachableBin(orgId, input.currentBinId);
    if (input.capacityUomId) await assertUsableUom(input.capacityUomId);

    await withConflict(() =>
      repo.updateContainer(orgId, id, {
        containerTypeId: input.containerTypeId,
        name: input.name,
        currentBinId: input.currentBinId,
        capacityQuantity: numericColumn(input.capacityQuantity),
        capacityUomId: input.capacityUomId,
        isEsdProtected: input.isEsdProtected,
        allowsMixedItems: input.allowsMixedItems,
        note: input.note,
        status: input.status,
      }),
    );

    return getContainer(orgId, id);
  };

  return { createContainer, listContainers, getContainer, updateContainer };
};

/**
 * A validated number for a `numeric` column, which the driver expects as a string. `undefined` and
 * `null` pass through untouched: one means "the request did not mention this field" and the other
 * "clear it", and collapsing them would turn every unrelated edit into a wipe.
 *
 * Three decimals because that is the column's scale, and the schema rejects a fourth — so this
 * formats, it never rounds.
 */
const numericColumn = (value: number | null | undefined): string | null | undefined =>
  value == null ? value : value.toFixed(3);

/** What the caller is told for each rule the database can reject a write on. */
const CONFLICT_RESPONSES: Record<ContainerConflict, { message: string; code: string }> = {
  containerCode: {
    message: 'That container code is already in use',
    code: 'CONTAINER_CODE_EXISTS',
  },
  // Reachable only on an update that sends one half of the pair: the other half is already in the
  // row, so the database is the only place that sees both.
  capacityPair: {
    message: 'A capacity needs both a quantity and a unit, or neither',
    code: 'CONTAINER_CAPACITY_INCOMPLETE',
  },
};

/**
 * Run a repository write, turning a rule the database rejected into a 409 that names WHICH one
 * rather than one opaque conflict.
 *
 * The translation lives here because choosing the status a client sees is a business decision; the
 * repository only reports which constraint fired. Anything that is not one of those rules is
 * re-thrown untouched — a genuine failure must not be dressed up as a 409.
 */
const withConflict = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    const conflict = containerConflictOf(err);
    if (!conflict) throw err;

    const { message, code } = CONFLICT_RESPONSES[conflict];
    throw createError(409, message, { code });
  }
};

export type ContainerService = ReturnType<typeof createContainerService>;
