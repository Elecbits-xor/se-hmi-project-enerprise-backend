import createError from 'http-errors';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import {
  toInventoryItem,
  toInventoryItemEvent,
  toInventoryItemSummary,
  toInventoryPackaging,
} from './inventory.dto.js';
import { inventoryConflictOf } from './inventory.repository.js';
import type {
  InventoryConflict,
  InventoryRepository,
  NewPackaging,
} from './inventory.repository.js';
import type {
  CreateInventoryItemInput,
  CreatePackagingInput,
  ListEventsQuery,
  ListInventoryQuery,
  UpdateInventoryItemInput,
  UpdatePackagingInput,
} from './inventory.schema.js';
import type {
  InventoryEventList,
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
    const mpnKey = normalizeMpn(input.mpn);
    const componentId = (await repo.findComponentIdByMpnKey(mpnKey)) ?? null;

    const { item } = await withConflict(() =>
      repo.create(
        {
          orgId: ctx.orgId,
          componentId,
          mpnKey,
          mpn: input.mpn,
          manufacturer: input.manufacturer,
          description: input.description,
          location: input.location,
          createdByMembershipId: ctx.membershipId,
        },
        input.packagings.map(toPackagingValues),
        ctx.membershipId,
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
    const { search, inStock, packaging, lowStock, sort, limit, offset } = query;
    const { rows, total } = await repo.list(orgId, {
      search,
      inStock,
      packaging,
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
   * Edit a part's descriptive fields. Neither identifier (`mpn`, `internalPartNumber`) is
   * editable — see the schema for why.
   */
  const updateItem = async (
    orgId: string,
    id: string,
    input: UpdateInventoryItemInput,
    membershipId: string,
  ): Promise<InventoryItem> => {
    // No key derivation here: the schema accepts descriptive fields only, so neither
    // identifier — and therefore neither normalized key — can move.
    const row = await withConflict(() => repo.update(orgId, id, input, membershipId));
    if (!row) throw createError(404, 'Inventory item not found');

    // Re-read for the joined creator name — same reason as createItem above.
    return getItem(orgId, id);
  };

  /** Add a packaging form to a part the org owns. */
  const addPackaging = async (
    orgId: string,
    itemId: string,
    input: CreatePackagingInput,
    membershipId: string,
  ): Promise<InventoryPackaging> => {
    // Prove the part exists in THIS org first. Without it the insert would fail on the
    // composite FK, which is a 500-shaped error for what is really a 404.
    const item = await repo.findById(orgId, itemId);
    if (!item) throw createError(404, 'Inventory item not found');

    const row = await withConflict(() =>
      repo.addPackaging(orgId, itemId, toPackagingValues(input), membershipId),
    );
    return toInventoryPackaging(row);
  };

  /** Update a form's stock and/or pricing. */
  const updatePackaging = async (
    orgId: string,
    itemId: string,
    packagingId: string,
    input: UpdatePackagingInput,
    membershipId: string,
  ): Promise<InventoryPackaging> => {
    const row = await withConflict(() =>
      repo.updatePackaging(orgId, itemId, packagingId, input, membershipId),
    );
    if (!row) throw createError(404, 'Packaging not found');

    return toInventoryPackaging(row);
  };

  /** Remove a packaging form from a part. */
  const removePackaging = async (
    orgId: string,
    itemId: string,
    packagingId: string,
    membershipId: string,
  ): Promise<void> => {
    const removed = await repo.removePackaging(orgId, itemId, packagingId, membershipId);
    if (!removed) throw createError(404, 'Packaging not found');
  };

  /** A page of a part's history, newest first. */
  const listEvents = async (
    orgId: string,
    itemId: string,
    query: ListEventsQuery,
  ): Promise<InventoryEventList> => {
    // Scope to the org before reading history, so a cross-org id 404s rather than
    // returning an empty timeline that implies the part exists elsewhere.
    const item = await repo.findById(orgId, itemId);
    if (!item) throw createError(404, 'Inventory item not found');

    const { limit, offset } = query;
    const { rows, total } = await repo.listEvents(orgId, itemId, { limit, offset });
    return {
      events: rows.map(toInventoryItemEvent),
      pagination: { total, limit, offset },
    };
  };

  return {
    createItem,
    listItems,
    getItem,
    updateItem,
    addPackaging,
    updatePackaging,
    removePackaging,
    listEvents,
  };
};

/** What the caller is told for each uniqueness rule the DB can reject a write on. */
const CONFLICT_RESPONSES: Record<InventoryConflict, { message: string; code: string }> = {
  mpn: {
    message: 'This part is already in your inventory',
    code: 'INVENTORY_MPN_EXISTS',
  },
  internalPartNumber: {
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
const toPackagingValues = (input: CreatePackagingInput): NewPackaging => ({
  packaging: input.packaging,
  supplierPartNumber: input.supplierPartNumber,
  stock: input.stock,
  moq: input.moq,
  leadTimeDays: input.leadTimeDays,
  currency: input.currency,
  priceBreaks: input.priceBreaks,
});

export type InventoryService = ReturnType<typeof createInventoryService>;
