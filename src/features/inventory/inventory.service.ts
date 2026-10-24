import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import type { MaterialItemType } from '../../shared/constants/constants.js';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import type { DistributorCategoriesService } from '../distributor-categories/index.js';
import type { CatalogueLookup } from '../sourcing/sourcing.catalogue-lookup.js';
import { fileComponentUnder } from './component-category.js';
import {
  toInventoryItem,
  toInventoryItemSummary,
  toInventoryPackaging,
  toMpnLookup,
} from './inventory.dto.js';
import { createStockRepository } from '../stock/stock.repository.js';
import { createStockService } from '../stock/stock.service.js';
import {
  createInventoryRepository,
  inventoryConflictOf,
} from './inventory.repository.js';
import type {
  CatalogueEntry,
  InventoryConflict,
  InventoryItemEdit,
  InventoryRepository,
  NewPackaging,
} from './inventory.repository.js';
import {
  PACKAGING_SPECS_BY_ITEM_TYPE,
  SPECS_BY_ITEM_TYPE,
  policyIssues,
} from './inventory.schema.js';
import type {
  CreateInventoryItemInput,
  CreatePackagingInput,
  ListInventoryQuery,
  MpnLookupQuery,
  UpdateInventoryItemInput,
  UpdatePackagingInput,
} from './inventory.schema.js';
import type {
  InventoryItem,
  InventoryList,
  InventoryPackaging,
  MpnLookup,
} from './inventory.types.js';

/**
 * Inventory business logic. Factory function + DI (no classes). Row -> response mapping
 * lives in the DTO module; this file is rules + orchestration.
 *
 * Every mutation writes its history row inside the repository's transaction, so there is
 * no path here that changes stock without recording who changed it.
 */
// Long enough for the distributors to be asked in turn (each rate-limited), short enough that
// saving a part never hangs on one: past it the part is created without the lookup's answer.
const CATALOGUE_LOOKUP_TIMEOUT_MS = 15_000;

export const createInventoryService = (deps: {
  repo: InventoryRepository;
  /** The client the repository was built on, so a part and its opening stock share a transaction. */
  db: DbClient;
  log?: Logger;
  /**
   * Looks an MPN up at the distributors when the catalogue does not know it yet, so a part typed in
   * by hand still gets its distributor category. Absent where calling out is unwanted (tests,
   * scripts); the part is then filed from the catalogue alone, as before.
   */
  catalogueLookup?: Pick<CatalogueLookup, 'lookup'>;
  // Resolves a distributor category to the material category it files under, and names it.
  distributorCategories?: Pick<DistributorCategoriesService, 'resolve' | 'describe'>;
}) => {
  const { repo, db, log, catalogueLookup, distributorCategories } = deps;

  /**
   * The catalogue entry for an MPN, asking the distributors when it is missing or has no
   * distributor category. Bounded and forgiving: a part is still created when the lookup is slow
   * or fails — it is filed from what the catalogue has, and can be re-filed later. `timedOut`
   * tells a preview that "not found" may only mean "not yet".
   */
  const catalogueEntryFor = async (
    rawMpn: string,
    mpnKey: string,
  ): Promise<{ entry: CatalogueEntry | undefined; timedOut: boolean }> => {
    const known = await repo.findCatalogueComponentByMpnKey(mpnKey);
    if (known?.distributorCategoryId || !catalogueLookup) {
      return { entry: known, timedOut: false };
    }
    // Caught on the lookup itself, not around the race: past the timeout it keeps running (and
    // still fills the catalogue for next time), and a failure then must not surface as an
    // unhandled rejection.
    const pending = catalogueLookup.lookup(rawMpn).catch((err: unknown) => {
      log?.warn(
        { err, mpn: rawMpn },
        'catalogue lookup failed; filing from the catalogue alone',
      );
      return undefined;
    });
    const timedOut = Symbol('timed out');
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<typeof timedOut>((resolve) => {
      timer = setTimeout(() => resolve(timedOut), CATALOGUE_LOOKUP_TIMEOUT_MS);
    });
    const found = await Promise.race([pending, timeout]).finally(() =>
      clearTimeout(timer),
    );
    if (found === timedOut) {
      log?.warn(
        { mpn: rawMpn, timeoutMs: CATALOGUE_LOOKUP_TIMEOUT_MS },
        'catalogue lookup timed out; filing from the catalogue alone',
      );
      return { entry: known, timedOut: true };
    }
    return { entry: found ?? known, timedOut: false };
  };

  /** The category a new component files under when the caller named none. */
  const derivedComponentCategory = async (
    catalogued:
      | { category: string | null; distributorCategoryId: string | null }
      | undefined,
  ): Promise<string> => {
    const mapped =
      catalogued?.distributorCategoryId && distributorCategories
        ? await distributorCategories.resolve(catalogued.distributorCategoryId)
        : undefined;
    return fileComponentUnder(mapped, catalogued?.category);
  };

  /**
   * The category a component may be filed under, spelled as the category stores it. Refused when
   * the org cannot see it (another org's), it is retired, or it is not a component category: the
   * code is printed in the part code, so it must name a category that will keep resolving.
   */
  const componentCategoryCode = async (orgId: string, code: string): Promise<string> => {
    const category = await repo.findCategoryForOrg(orgId, code);
    if (!category || category.status !== 'active' || category.itemType !== 'component') {
      throw createError(422, `"${code}" is not an active component category`, {
        code: 'INVENTORY_CATEGORY_UNKNOWN',
      });
    }
    return category.code;
  };

  /**
   * What adding a component with this MPN would do, before it is saved: whether the org already
   * holds it, the part the distributors know it as, and the category it would be filed under when
   * none is picked. The same lookup and filing rule as create, so the preview and the save agree.
   *
   * A part the org already holds is not looked up at the distributors: it cannot be added again,
   * so a call would be spent on a part the form is about to refuse.
   */
  const lookupMpn = async (orgId: string, query: MpnLookupQuery): Promise<MpnLookup> => {
    const mpnKey = normalizeMpn(query.mpn);
    const existingItem = await repo.findItemByMpnKey(orgId, mpnKey);
    const { entry, timedOut } = existingItem
      ? { entry: await repo.findCatalogueComponentByMpnKey(mpnKey), timedOut: false }
      : await catalogueEntryFor(query.mpn, mpnKey);

    const code = await derivedComponentCategory(entry);
    const category = await repo.findCategoryForOrg(orgId, code);
    const distributorCategory =
      entry?.distributorCategoryId && distributorCategories
        ? await distributorCategories.describe(entry.distributorCategoryId)
        : undefined;

    return toMpnLookup({
      mpn: query.mpn,
      existingItem,
      entry,
      distributorCategory,
      category: { code, name: category?.name ?? code },
      timedOut,
    });
  };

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
    if (input.mslLevelId) await assertUsableMslLevel(input.mslLevelId);

    const specs = { ...(input.specs ?? {}) };
    const rawMpn =
      input.itemType === 'component' && typeof specs.mpn === 'string' ? specs.mpn : null;
    const mpnKey = rawMpn ? normalizeMpn(rawMpn) : null;
    const catalogued =
      rawMpn && mpnKey ? (await catalogueEntryFor(rawMpn, mpnKey)).entry : undefined;
    const componentId = catalogued?.id ?? null;
    // Every component leaves here with a category: the caller's (checked), else the one its
    // distributor category maps to, else `Oth`.
    if (input.itemType === 'component') {
      specs.category =
        typeof specs.category === 'string'
          ? await componentCategoryCode(ctx.orgId, specs.category)
          : await derivedComponentCategory(catalogued);
    }

    const { item } = await withConflict(() =>
      // One transaction for the part and its opening stock: a bin refused for the stock rolls the
      // part back too, rather than leaving a part that reads "out of stock" for no visible reason.
      db.transaction(async (tx) => {
        const created = await createInventoryRepository(tx).create(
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
            minRemainingShelfLifeDays: input.minRemainingShelfLifeDays,
            mslLevelId: input.mslLevelId,
            rohsStatus: input.rohsStatus,
            hsnCode: input.hsnCode,
            minStorageTemperatureC: toNumeric(input.minStorageTemperatureC),
            maxStorageTemperatureC: toNumeric(input.maxStorageTemperatureC),
            createdByMembershipId: ctx.membershipId,
          },
          input.packagings.map((form) => toPackagingValues(form, input.itemType)),
        );
        if (input.openingStock) {
          await createStockService({
            repo: createStockRepository(tx),
            db: tx,
            log,
          }).postOpeningStock({
            orgId: ctx.orgId,
            materialId: created.item.id,
            openingStock: input.openingStock,
            membershipId: ctx.membershipId,
          });
        }
        return created;
      }),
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
    const {
      search,
      inStock,
      packagingId,
      lowStock,
      reserved,
      category,
      sort,
      limit,
      offset,
    } = query;
    const { rows, total } = await repo.list(orgId, {
      search,
      inStock,
      packagingId,
      lowStock,
      reserved,
      category,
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
   * Edit a part's descriptive fields, its storage and quality policy, and its `specs`. Neither
   * identifier (`mpn`, `materialCode`) can move — see the schema for why.
   *
   * The stored row is read first because most of these rules are about the RESULT, not the
   * patch: "shelf life on" is valid or not depending on the duration already saved, and a specs
   * merge has to be validated as the object it will become.
   */
  const updateItem = async (
    orgId: string,
    id: string,
    input: UpdateInventoryItemInput,
  ): Promise<InventoryItem> => {
    const current = await repo.findById(orgId, id);
    if (!current) throw createError(404, 'Inventory item not found');

    const {
      specs: specsPatch,
      shelfLifeApplicable,
      shelfLifeDays,
      minRemainingShelfLifeDays,
      minStorageTemperatureC,
      maxStorageTemperatureC,
      ...plain
    } = input;

    /*
     * Tracking method is part of the ledger's grain: a lot-tracked item's positions carry a lot,
     * an untracked one's do not. Switching it with history in place would leave old positions
     * that break the new rule, so it is only open while nothing has ever been posted.
     */
    if (
      plain.trackingMethod &&
      plain.trackingMethod !== current.trackingMethod &&
      (await repo.hasStockHistory(orgId, id))
    ) {
      throw createError(
        409,
        'Tracking method cannot change once the item has stock history',
        { code: 'INVENTORY_TRACKING_METHOD_LOCKED' },
      );
    }
    if (plain.mslLevelId) await assertUsableMslLevel(plain.mslLevelId);

    // Turning shelf life OFF takes its duration and receipt floor with it: both are meaningless
    // without it, and the table's CHECK refuses a duration on an item that has none.
    const isShelfLifeOff = shelfLifeApplicable === false;
    const next = {
      shelfLifeApplicable: shelfLifeApplicable ?? current.shelfLifeApplicable,
      shelfLifeDays: isShelfLifeOff
        ? null
        : shelfLifeDays !== undefined
          ? shelfLifeDays
          : current.shelfLifeDays,
      minRemainingShelfLifeDays: isShelfLifeOff
        ? null
        : minRemainingShelfLifeDays !== undefined
          ? minRemainingShelfLifeDays
          : current.minRemainingShelfLifeDays,
      minStorageTemperatureC:
        minStorageTemperatureC !== undefined
          ? minStorageTemperatureC
          : numericOrNull(current.minStorageTemperatureC),
      maxStorageTemperatureC:
        maxStorageTemperatureC !== undefined
          ? maxStorageTemperatureC
          : numericOrNull(current.maxStorageTemperatureC),
    };
    const [issue] = policyIssues(next);
    if (issue) {
      throw createError(422, issue.message, {
        code: 'INVENTORY_POLICY_INVALID',
        details: { path: issue.path },
      });
    }

    const nextSpecs =
      specsPatch !== undefined
        ? mergeSpecs(current.itemType, current.specs, specsPatch)
        : undefined;
    // A category the part is MOVED to must be one the org can file under (mergeSpecs only knows
    // the move is allowed, not that the target exists).
    if (
      current.itemType === 'component' &&
      typeof nextSpecs?.category === 'string' &&
      nextSpecs.category !== (current.specs as { category?: unknown } | null)?.category
    ) {
      nextSpecs.category = await componentCategoryCode(orgId, nextSpecs.category);
    }
    /*
     * The code does NOT move with the category.
     *
     * It used to: moving a part out of `Oth` rewrote `EL-Oth-0000012` to `EL-Dio-0000012`, on the
     * reasoning that a component's code prints its category and should keep telling the truth.
     * That held while the code was ours alone. It no longer is — a code is printed on a purchase
     * order the vendor signs, on the label they put on the box, and on the bin card the part is
     * stored against. An identifier that rewrites itself invalidates every one of those the
     * moment somebody corrects a category, and the correction is invisible from the paper.
     *
     * So the code is issued once and kept. `specs.category` carries what the part is filed as
     * now, and the family segment records what it was filed as when the code was issued. The two
     * can disagree, and that is the point: one is a classification, the other is a name.
     *
     * The number was always the stable half — one counter per org across every family exists so
     * a re-filing could not collide. Keeping the whole code simply extends that promise to the
     * string anyone actually reads.
     */

    const touchesShelfLife = [
      shelfLifeApplicable,
      shelfLifeDays,
      minRemainingShelfLifeDays,
    ].some((value) => value !== undefined);
    const values: InventoryItemEdit = {
      ...definedOnly(plain),
      ...(touchesShelfLife
        ? {
            shelfLifeApplicable: next.shelfLifeApplicable,
            shelfLifeDays: next.shelfLifeDays,
            minRemainingShelfLifeDays: next.minRemainingShelfLifeDays,
          }
        : {}),
      ...(minStorageTemperatureC !== undefined
        ? { minStorageTemperatureC: toNumeric(minStorageTemperatureC) }
        : {}),
      ...(maxStorageTemperatureC !== undefined
        ? { maxStorageTemperatureC: toNumeric(maxStorageTemperatureC) }
        : {}),
      ...(nextSpecs ? { specs: nextSpecs } : {}),
    };

    const row = await withConflict(() => repo.update(orgId, id, values));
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

  /** The MSL level must exist and still be offered — the FK alone would answer with a 500. */
  const assertUsableMslLevel = async (mslLevelId: string): Promise<void> => {
    const level = await repo.findMslLevelById(mslLevelId);
    if (!level) {
      throw createError(404, 'MSL level not found', { code: 'MSL_LEVEL_NOT_FOUND' });
    }
    if (level.status !== 'active') {
      throw createError(422, 'That MSL level is no longer in use', {
        code: 'MSL_LEVEL_INACTIVE',
      });
    }
  };

  return {
    createItem,
    lookupMpn,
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

/** The API speaks numbers; a `numeric` column is written as a string to keep its precision. */
const toNumeric = (value: number | null | undefined): string | null | undefined =>
  value === undefined ? undefined : value === null ? null : String(value);

const numericOrNull = (value: string | null): number | null =>
  value === null ? null : Number(value);

/** Keys the caller actually sent. `undefined` means "leave it", so it must not reach the SET. */
const definedOnly = <T extends Record<string, unknown>>(values: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as Partial<T>;

/**
 * Apply a merge patch to stored `specs` and validate the RESULT against the item type's shape.
 *
 * Validating the merged object rather than the patch is what makes an edit exactly as strict as
 * a create: a patch that is fine on its own can still produce an object with an unknown key left
 * over, or a board with its required layer count removed.
 */
const mergeSpecs = (
  itemType: MaterialItemType,
  stored: unknown,
  patch: Record<string, unknown>,
): Record<string, unknown> => {
  const base =
    stored && typeof stored === 'object'
      ? { ...(stored as Record<string, unknown>) }
      : {};
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }

  // Every component has a family, and its code prints it: it can never be removed.
  if (itemType === 'component' && !merged.category) {
    throw createError(422, 'A component needs a category', {
      code: 'INVENTORY_CATEGORY_REQUIRED',
    });
  }
  // And it is fixed once set, like the MPN, because the code carries it. The one way out is
  // `Oth`: a part filed there because nothing placed it may be given its real family, once.
  if (
    itemType === 'component' &&
    base.category &&
    base.category !== 'Oth' &&
    merged.category !== base.category
  ) {
    throw createError(422, 'The category cannot be changed once set', {
      code: 'INVENTORY_CATEGORY_LOCKED',
    });
  }

  // The MPN is the part's identity — the catalogue link and receipt matching resolve from it.
  if (itemType === 'component' && merged.mpn !== base.mpn) {
    throw createError(422, 'The MPN cannot be changed; add the part again instead', {
      code: 'INVENTORY_MPN_IMMUTABLE',
    });
  }

  const parsed = SPECS_BY_ITEM_TYPE[itemType].safeParse(merged);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw createError(400, issue?.message ?? 'Invalid specs', {
    code: 'INVALID_SPECS',
    details: { itemType, path: ['specs', ...(issue?.path ?? [])] },
  });
};

export type InventoryService = ReturnType<typeof createInventoryService>;
