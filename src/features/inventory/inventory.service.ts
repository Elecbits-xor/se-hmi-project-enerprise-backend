import createError from 'http-errors';
import type { MaterialItemType } from '../../shared/constants/constants.js';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import {
  toInventoryItem,
  toInventoryItemSummary,
  toInventoryPackaging,
} from './inventory.dto.js';
import { inventoryConflictOf } from './inventory.repository.js';
import type {
  InventoryConflict,
  InventoryRepository,
  NewPackaging,
} from './inventory.repository.js';
import { PACKAGING_SPECS_BY_ITEM_TYPE } from './inventory.schema.js';
import type {
  CreateInventoryItemInput,
  CreatePackagingInput,
  ListInventoryQuery,
  UpdateInventoryItemInput,
  UpdatePackagingInput,
} from './inventory.schema.js';
import type {
  InventoryItem,
  InventoryList,
  InventoryPackaging,
} from './inventory.types.js';

/**
 * Inventory business logic. Factory function + DI (no classes). Row -> response mapping
 * lives in the DTO module; this file is rules + orchestration.
 *
 * Every mutation writes its history row inside the repository's transaction, so there is
 * no path here that changes stock without recording who changed it.
 */
export const createInventoryService = (deps: { repo: InventoryRepository }) => {
  const { repo } = deps;

  /** A part the caller's org owns, with its packaging forms. */
  const getItem = async (orgId: string, id: string): Promise<InventoryItem> => {
    const row = await repo.findById(orgId, id);
    // A cross-org id is a 404, not a 403 — the endpoint must not confirm that a row it
    // won't return exists.
    if (!row) throw createError(404, 'Inventory item not found');

    return toInventoryItem(row, await repo.findPackagings(orgId, id));
  };

  /**
   * Add a part to the org's inventory.
   *
   * The catalog is consulted but never required: a matching `components` row is linked so
   * the part inherits its datasheet, classification and HSN, and its absence simply
   * leaves the link null rather than refusing a part the catalog has not seen yet.
   *
   * The internal part number is not passed down — the repository allocates it from the
   * org's counter inside the create transaction, so it cannot be supplied or collided
   * with from here.
   */
  const createItem = async (
    input: CreateInventoryItemInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<InventoryItem> => {
    // The same normalization `components.mpn_key` uses, so an org's row and the catalog
    // entry it links to are keyed identically.
    /**
     * The caller now states the base unit, where it used to be inherited from the item type — so
     * the countable-unit check moves HERE. It is not optional politeness: an item based on a
     * packaging unit ("reel") reports a quantity whose meaning changes with every delivery.
     */
    await assertUsableBaseUom(input.baseUomId);

    const specs = { ...(input.specs ?? {}) };
    const rawMpn =
      input.itemType === 'component' && typeof specs.mpn === 'string' ? specs.mpn : null;
    const mpnKey = rawMpn ? normalizeMpn(rawMpn) : null;
    const componentId = mpnKey
      ? ((await repo.findComponentIdByMpnKey(mpnKey)) ?? null)
      : null;

    const { item } = await withConflict(() =>
      repo.create(
        {
          orgId: ctx.orgId,
          componentId,
          manufacturer: input.manufacturer,
          description: input.description,
          name: input.name,
          revision: input.revision,
          itemType: input.itemType,
          // Already validated against the shape for this itemType by the request schema, so it is
          // stored as given. `{}` rather than null: the column is NOT NULL with an object CHECK.
          specs,
          // Stated by the caller now that no item-type row carries defaults. The optional ones
          // fall through to the column defaults rather than being guessed here.
          baseUomId: input.baseUomId,
          trackingMethod: input.trackingMethod,
          shelfLifeApplicable: input.shelfLifeApplicable,
          shelfLifeDays: input.shelfLifeDays,
          inspectionRequired: input.inspectionRequired,
          isEsdSensitive: input.isEsdSensitive,
          isStockable: input.isStockable,
          createdByMembershipId: ctx.membershipId,
        },
        input.packagings.map((form) => toPackagingValues(form, input.itemType)),
      ),
    );

    // Re-read rather than shaping the INSERT's own rows: the response reports the creator
    // as { id, name }, and a name only exists once membership -> user is joined, which a
    // `returning()` cannot do. One read keeps a single path that builds this response, so
    // create and get can't drift into disagreeing about the same part.
    return getItem(ctx.orgId, item.id);
  };

  /** A page of the org's inventory, newest first by default. */
  const listItems = async (
    orgId: string,
    query: ListInventoryQuery,
  ): Promise<InventoryList> => {
    const { search, inStock, packagingId, lowStock, sort, limit, offset } = query;
    const { rows, total } = await repo.list(orgId, {
      search,
      inStock,
      packagingId,
      lowStock,
      sort,
      limit,
      offset,
    });
    return {
      items: rows.map(toInventoryItemSummary),
      pagination: { total, limit, offset },
    };
  };

  /**
   * Edit a part's descriptive fields. Neither identifier (`mpn`, `materialCode`) is
   * editable — see the schema for why.
   */
  const updateItem = async (
    orgId: string,
    id: string,
    input: UpdateInventoryItemInput,
  ): Promise<InventoryItem> => {
    // No key derivation here: the schema accepts descriptive fields only, so neither
    // identifier — and therefore neither normalized key — can move.
    const row = await withConflict(() => repo.update(orgId, id, input));
    if (!row) throw createError(404, 'Inventory item not found');

    // Re-read for the joined creator name — same reason as createItem above.
    return getItem(orgId, id);
  };

  /** Add a packaging form to a part the org owns. */
  const addPackaging = async (
    orgId: string,
    itemId: string,
    input: CreatePackagingInput,
  ): Promise<InventoryPackaging> => {
    // Prove the part exists in THIS org first. Without it the insert would fail on the
    // composite FK, which is a 500-shaped error for what is really a 404.
    const item = await repo.findById(orgId, itemId);
    if (!item) throw createError(404, 'Inventory item not found');

    const row = await withConflict(() =>
      repo.addPackaging(orgId, itemId, toPackagingValues(input, item.itemType)),
    );
    return toInventoryPackaging(row);
  };

  /** Update a form's stock and/or pricing. */
  const updatePackaging = async (
    orgId: string,
    itemId: string,
    packagingId: string,
    input: UpdatePackagingInput,
  ): Promise<InventoryPackaging> => {
    const item = await repo.findById(orgId, itemId);
    if (!item) throw createError(404, 'Inventory item not found');
    const { specs: rawSpecs, ...pricing } = input;
    const specs =
      rawSpecs === undefined ? undefined : parsePackagingSpecs(item.itemType, rawSpecs);
    const row = await withConflict(() =>
      repo.updatePackaging(orgId, itemId, packagingId, {
        ...pricing,
        ...(specs ? { specs } : {}),
      }),
    );
    if (!row) throw createError(404, 'Packaging not found');

    return toInventoryPackaging(row);
  };

  /** Remove a packaging form from a part. */
  const removePackaging = async (
    orgId: string,
    itemId: string,
    packagingId: string,
  ): Promise<void> => {
    const removed = await repo.removePackaging(orgId, itemId, packagingId);
    if (!removed) throw createError(404, 'Packaging not found');
  };

  // --- Item types -----------------------------------------------------------
  /**
   * An item's base unit must be COUNTABLE. A `packaging` unit ("reel", "box") describes how goods
   * arrived, not how many there are, so an item based on one would report a quantity that changes
   * meaning with every delivery.
   */
  const assertUsableBaseUom = async (uomId: string): Promise<void> => {
    const uom = await repo.findUomById(uomId);
    if (!uom) {
      throw createError(404, 'Unit of measure not found', { code: 'UOM_NOT_FOUND' });
    }
    if (uom.status !== 'active') {
      throw createError(422, `Unit ${uom.code} is no longer in use`, {
        code: 'UOM_INACTIVE',
      });
    }
    if (uom.category === 'packaging') {
      throw createError(
        422,
        `${uom.code} is a packaging unit and cannot be a base unit — stock is counted in what is inside the packaging, not in packages`,
        { code: 'UOM_CATEGORY_NOT_COUNTABLE' },
      );
    }
  };

  return {
    createItem,
    listItems,
    getItem,
    updateItem,
    addPackaging,
    updatePackaging,
    removePackaging,
  };
};

/** What the caller is told for each uniqueness rule the DB can reject a write on. */
const CONFLICT_RESPONSES: Record<InventoryConflict, { message: string; code: string }> = {
  mpn: {
    message: 'This part is already in your inventory',
    code: 'INVENTORY_MPN_EXISTS',
  },
  materialCode: {
    message: 'That internal part number is already in use',
    code: 'INVENTORY_INTERNAL_PN_EXISTS',
  },
  packaging: {
    message: 'That packaging form already exists for this part',
    code: 'INVENTORY_PACKAGING_EXISTS',
  },
};

/**
 * Run a repository write, turning a uniqueness collision into the 409 that names WHICH
 * identity collided. A caller who already stocks that MPN needs a different answer from
 * one whose packaging form is a duplicate, so each rule gets its own message and code
 * rather than collapsing into one opaque conflict.
 *
 * The check lives here rather than in the repository because choosing the status a client
 * sees is a business decision; the repository only says which rule the database rejected.
 * Anything that isn't one of those rules is re-thrown untouched — a genuine failure must
 * not be dressed up as a 409.
 */

const withConflict = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    const conflict = inventoryConflictOf(err);
    if (!conflict) throw err;

    const { message, code } = CONFLICT_RESPONSES[conflict];
    throw createError(409, message, { code });
  }
};

/** Validated packaging input -> the column values. Kept out of the service body because
 *  both create paths (with the item, and on its own) need exactly the same mapping. */
const parsePackagingSpecs = (itemType: MaterialItemType, specs: unknown) => {
  const parsed = PACKAGING_SPECS_BY_ITEM_TYPE[itemType].safeParse(specs ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw createError(400, issue?.message ?? 'Invalid packaging specs', {
    code: 'INVALID_PACKAGING_SPECS',
    details: { itemType, path: issue?.path },
  });
};

const toPackagingValues = (
  input: CreatePackagingInput,
  itemType: MaterialItemType,
): NewPackaging => ({
  packagingId: input.packagingId,
  moq: input.moq,
  leadTimeDays: input.leadTimeDays,
  currency: input.currency,
  priceBreaks: input.priceBreaks,
  specs: parsePackagingSpecs(itemType, input.specs),
});

export type InventoryService = ReturnType<typeof createInventoryService>;
