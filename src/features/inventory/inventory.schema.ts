import type { MaterialItemType } from '../../shared/constants/constants.js';
import {
  CURRENCIES,
  ITEM_STATUSES,
  ITEM_TRACKING_METHODS,
  MATERIAL_CATEGORY_CODE_PATTERN,
  MATERIAL_ITEM_TYPES,
  OFFER_PROVIDER_SOURCES,
  ROHS_STATUSES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { openingStockSchema } from '../stock/stock.schema.js';

// A material category code's shape. Which codes exist is data (`material_categories`), not a list
// fixed here, so the service checks the org may use it.
const materialCategoryCodeSchema = z
  .string()
  .trim()
  .regex(new RegExp(MATERIAL_CATEGORY_CODE_PATTERN), 'Use 2 to 4 letters or digits');

/**
 * Request and response schemas for inventory.
 *
 * Every group is declared once and reused by both sides, so the documented response is
 * provably the shape that was accepted.
 */

// --- Shared groups ----------------------------------------------------------

/**
 * One rung of a quantity ladder. `unitPrice` allows 0 — consigned or free sample stock
 * is real and refusing to record it would push someone to enter a fake price — but never
 * a negative, which is always an error.
 */
const priceBreakSchema = z.object({
  qty: z.number().int().positive(),
  unitPrice: z.number().nonnegative(),
});

/**
 * The full ladder. Required to be strictly ascending by qty, because price lookup reads
 * the last rung whose qty a caller's order meets — with a duplicate or an out-of-order
 * rung that answer depends on array order, which is not a decision anyone made.
 */
const priceBreaksSchema = z
  .array(priceBreakSchema)
  .min(1)
  .max(50)
  .superRefine((breaks, ctx) => {
    for (let i = 1; i < breaks.length; i += 1) {
      if (breaks[i].qty <= breaks[i - 1].qty) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [i, 'qty'],
          message: 'Price breaks must be ordered by ascending, non-repeating qty',
        });
        return;
      }
    }
  });

/**
 * A packaging form's PRICING. There is no quantity here any more.
 *
 * `packagingId` names a row in the platform's `packagings` master rather than a pgEnum value.
 * The enum's defence was that "stock and price hang off it, so an unrecognised value would be a
 * pile nothing can price" — half of that left with the stock column, and the platform already
 * maintains one list of physical forms that `containers` reads too. A form the list lacks is
 * requested through `catalogue_requests`, not added by migration.
 *
 * The id is validated for SHAPE here and for EXISTENCE in the service: a uuid that names no
 * form is a 422 about the form, not a foreign-key error about a constraint.
 */
const packagingInputShape = {
  packagingId: z.string().uuid(),
  moq: z.number().int().positive().optional(),
  leadTimeDays: z.number().int().min(0).optional(),
  currency: z.enum(CURRENCIES),
  priceBreaks: priceBreaksSchema,
  /**
   * Fields that exist only for this material's type — a component's distributor SKU, a board's
   * panel count. Checked against `PACKAGING_SPECS_BY_ITEM_TYPE` once the part's type is known.
   */
  specs: z.record(z.string(), z.unknown()).optional(),
};

export const createPackagingSchema = z.object(packagingInputShape).strict();

/**
 * A set of packaging forms with no form named twice.
 *
 * `uq_inventory_packagings_item_packaging` already makes this impossible to store, but
 * that fires mid-transaction as a 409 naming a constraint. Two "Tape & Reel" entries in
 * one request is a malformed body, not a conflict with existing state — so it is caught
 * here, as a 400 pointing at the offending index. Every duplicate is flagged rather than
 * just the first, so a long form is fixed in one pass.
 */
const uniquePackagingForms = <T extends { packagingId: string }>(
  forms: T[],
  ctx: z.RefinementCtx,
): void => {
  const seen = new Set<string>();
  forms.forEach((form, i) => {
    if (seen.has(form.packagingId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [i, 'packagingId'],
        message: 'Duplicate packaging form — each form may appear once',
      });
    }
    seen.add(form.packagingId);
  });
};

/**
 * Every field optional, but at least one present, so an empty body is a 400 rather than a write
 * that changes nothing and still records an event saying it did.
 *
 * `stock` IS GONE, and this is the most consequential endpoint change in the whole redesign: it
 * is "no stock-edit shortcuts" becoming real rather than intended. A quantity is now only ever
 * changed by a posting that names its reason and leaves a signed movement behind.
 *
 * `.strict()` alone would reject a `stock` key with a generic "unrecognized key", which tells a
 * caller nothing about where the capability went — so the refinement below fires first and names
 * the replacement. That matters because the old behaviour was an absolute `PATCH { stock: N }`,
 * and a client still sending one deserves an answer rather than a shrug.
 */
export const updatePackagingSchema = z
  .object({
    packagingId: packagingInputShape.packagingId.optional(),
    moq: packagingInputShape.moq,
    leadTimeDays: packagingInputShape.leadTimeDays,
    currency: packagingInputShape.currency.optional(),
    priceBreaks: priceBreaksSchema.optional(),
    specs: packagingInputShape.specs,
  })
  .passthrough()
  .superRefine((body, ctx) => {
    if ('stock' in body) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['stock'],
        message:
          'Stock is no longer editable here. Post a stock adjustment instead, which records the reason and the movement.',
      });
    }
    const known = new Set([
      'packagingId',
      'moq',
      'leadTimeDays',
      'currency',
      'priceBreaks',
      'specs',
    ]);
    const provided = Object.keys(body).filter((k) => known.has(k));
    for (const key of Object.keys(body)) {
      if (!known.has(key) && key !== 'stock') {
        ctx.addIssue({
          code: z.ZodIssueCode.unrecognized_keys,
          keys: [key],
          message: `Unrecognized key '${key}'`,
        });
      }
    }
    if (provided.length === 0 && !('stock' in body)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'At least one field must be provided',
      });
    }
  });

// --- Create / update item ---------------------------------------------------

/**
 * Create a stocked part, with at least one packaging form. Stock and price live on the
 * forms, so a part created without one would be an inventory row holding nothing at no
 * price — more forms are added afterwards via POST /items/:itemId/packagings.
 *
 * `materialCode` is NOT accepted here — the server allocates it from the org's own
 * counter (`CPN-EL-000001` for a component, `PCB-` for a board, `ENC-` for an enclosure)
 * inside the create transaction. That is what lets
 * stock arrive automatically from a vendor dispatch: an arriving part nobody has listed
 * still gets a number, where a required user-entered field would fail the delivery. It is
 * not editable afterwards either — see `updateInventoryItemSchema`.
 */
// --- Classification & storage policy ---------------------------------------

/**
 * An Indian HSN tariff code: 4, 6 or 8 digits, the chapter-heading-subheading ladder. Nothing
 * in between is a code, and a letter anywhere means somebody pasted the description.
 */
const hsnCodeField = z
  .string()
  .trim()
  .regex(/^(\d{4}|\d{6}|\d{8})$/, 'An HSN code is 4, 6 or 8 digits');

/** The column is numeric(5,2), so two decimals and a bound the column can actually hold. */
const storageTemperatureField = z.number().min(-273.15).max(999.99).multipleOf(0.01);

/**
 * Cross-field rules that hold on create AND on the merged result of an edit. Declared once so
 * the two paths cannot disagree about what a coherent policy is; the service applies the same
 * function to "stored row + patch" before it writes.
 */
export const policyIssues = (policy: {
  shelfLifeApplicable?: boolean | null;
  shelfLifeDays?: number | null;
  minRemainingShelfLifeDays?: number | null;
  minStorageTemperatureC?: number | null;
  maxStorageTemperatureC?: number | null;
}): { path: string; message: string }[] => {
  const issues: { path: string; message: string }[] = [];
  // Mirrors `inventory_items_shelf_life_chk`, so the caller gets a field error rather than a
  // constraint name.
  if (policy.shelfLifeApplicable && !policy.shelfLifeDays) {
    issues.push({
      path: 'shelfLifeDays',
      message: 'Shelf life needs a duration in days',
    });
  }
  if (!policy.shelfLifeApplicable && policy.shelfLifeDays) {
    issues.push({
      path: 'shelfLifeApplicable',
      message: 'Turn shelf life on to give it a duration',
    });
  }
  // A receipt floor at or above the whole shelf life would refuse every delivery ever made.
  if (
    policy.minRemainingShelfLifeDays != null &&
    policy.shelfLifeDays &&
    policy.minRemainingShelfLifeDays >= policy.shelfLifeDays
  ) {
    issues.push({
      path: 'minRemainingShelfLifeDays',
      message: 'The minimum left at receipt must be shorter than the shelf life itself',
    });
  }
  if (
    policy.minStorageTemperatureC != null &&
    policy.maxStorageTemperatureC != null &&
    policy.minStorageTemperatureC > policy.maxStorageTemperatureC
  ) {
    issues.push({
      path: 'minStorageTemperatureC',
      message: 'Min storage temperature must not exceed the max',
    });
  }
  return issues;
};

export const createInventoryItemSchema = z
  .object({
    manufacturer: z.string().trim().max(200).optional(),
    description: z.string().trim().max(2000).optional(),
    // What a human calls the part, and the other half of identity now that mpn is nullable.
    name: z.string().trim().min(1).max(200),
    revision: z.string().trim().max(20).optional(),
    // WHICH KIND of thing this is — a closed enum, not a per-org row.
    itemType: z.enum(MATERIAL_ITEM_TYPES),
    /**
     * REQUIRED, and it cannot be defaulted: every quantity anywhere is an integer in this unit,
     * so an item without one holds stock figures that mean nothing. It used to be inherited from
     * the item type's `default_base_uom_id`; with the type reduced to an enum there is nowhere for
     * that default to live, so the caller states it.
     */
    baseUomId: z.string().uuid(),
    /**
     * Policy, formerly inherited from the item type. Each is optional and falls back to the
     * COLUMN default, which is the conservative reading: lot-tracked, inspected, not ESD-sensitive,
     * stockable, no shelf life.
     */
    trackingMethod: z.enum(ITEM_TRACKING_METHODS).optional(),
    shelfLifeApplicable: z.boolean().optional(),
    shelfLifeDays: z.number().int().positive().nullish(),
    inspectionRequired: z.boolean().optional(),
    isEsdSensitive: z.boolean().optional(),
    isStockable: z.boolean().optional(),
    /*
     * The rest of the record. All optional: a part can be listed before anyone has read its
     * datasheet, and each falls back to its column default (NULL, or `unknown` for RoHS).
     * Storage temperature is not decoration — put-away refuses a bin whose zone runs outside it.
     */
    minRemainingShelfLifeDays: z.number().int().min(0).nullish(),
    mslLevelId: z.string().uuid().nullish(),
    rohsStatus: z.enum(ROHS_STATUSES).optional(),
    hsnCode: hsnCodeField.nullish(),
    minStorageTemperatureC: storageTemperatureField.nullish(),
    maxStorageTemperatureC: storageTemperatureField.nullish(),
    // `location` is GONE. Free text could not say which bin, and a quantity now names one —
    // where material sits is `stock_positions.bin_id`, written by a posting.
    // At least one form, and at most one row per form. A part with no form has no stock
    // and no price, so it is a row nothing can answer a question about; two "cut tape"
    // entries is one pile described twice, with two conflicting counts.
    packagings: z
      .array(createPackagingSchema)
      .min(1)
      .max(20)
      .superRefine(uniquePackagingForms),
    /**
     * The type-specific fields. Validated against the shape for THIS `itemType` in the refinement
     * below, not here: a flat request body cannot be a discriminated union, so the discriminant is
     * read first and the shape looked up from it.
     */
    specs: z.record(z.string(), z.unknown()).optional(),
    /**
     * Stock the org already holds of this part, booked as available on the shelves named, in the
     * same transaction as the part. Needs `stock:adjust` on top of create: it puts material on
     * the books with no PO, GRN or inspection behind it.
     */
    openingStock: openingStockSchema.optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    for (const issue of policyIssues(body)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [issue.path],
        message: issue.message,
      });
    }
    /**
     * `specs` is checked against `SPECS_BY_ITEM_TYPE[body.itemType]`, and the failures are
     * re-reported under `specs.<field>` so the caller sees which field is wrong rather than being
     * told the object as a whole is invalid.
     *
     * Absent `specs` is legal — a part can be listed before anyone knows its package — EXCEPT
     * where the shape has a required field, which the parse below reports on its own.
     */
    const shape = SPECS_BY_ITEM_TYPE[body.itemType];
    const parsed = shape.safeParse(body.specs ?? {});
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ ...issue, path: ['specs', ...issue.path] });
      }
    }
    const packagingShape = PACKAGING_SPECS_BY_ITEM_TYPE[body.itemType];
    body.packagings.forEach((form, i) => {
      const packagingParsed = packagingShape.safeParse(form.specs ?? {});
      if (packagingParsed.success) return;
      for (const issue of packagingParsed.error.issues) {
        ctx.addIssue({ ...issue, path: ['packagings', i, 'specs', ...issue.path] });
      }
    });
  });

/**
 * The descriptive fields, the storage and quality policy, and `specs`. Both identifiers are
 * deliberately absent:
 *
 *  - `materialCode` is allocated by the server from the org's gap-free counter, so
 *    letting it be edited would hand back the one guarantee generating it bought — that
 *    every part carries a number nobody had to type and no two can collide.
 *  - `mpn` is the part's identity, the key the catalog link and the automatic-receipt
 *    match both resolve from. Changing it would silently repoint an existing stock
 *    history at a different physical part.
 *
 * Either correction is a delete-and-re-add, which costs the history — and that is the
 * point: the history is evidence about stock that physically moved.
 */
export const updateInventoryItemSchema = z
  .object({
    manufacturer: z.string().trim().max(200).nullish(),
    description: z.string().trim().max(2000).nullish(),
    name: z.string().trim().min(1).max(200).optional(),
    revision: z.string().trim().max(20).nullish(),
    /*
     * Policy. Validated field by field here; the cross-field rules (`policyIssues`) run in the
     * service against the STORED row merged with this patch, because "shelf life on" is only
     * coherent or not once you know the duration that is already saved.
     *
     * `trackingMethod` is accepted but refused once the item has any stock history — see the
     * service. `baseUomId` is not editable at all: every stored quantity is an integer in that
     * unit, so changing it would silently re-denominate the ledger.
     */
    trackingMethod: z.enum(ITEM_TRACKING_METHODS).optional(),
    shelfLifeApplicable: z.boolean().optional(),
    shelfLifeDays: z.number().int().positive().nullish(),
    minRemainingShelfLifeDays: z.number().int().min(0).nullish(),
    mslLevelId: z.string().uuid().nullish(),
    rohsStatus: z.enum(ROHS_STATUSES).optional(),
    hsnCode: hsnCodeField.nullish(),
    minStorageTemperatureC: storageTemperatureField.nullish(),
    maxStorageTemperatureC: storageTemperatureField.nullish(),
    inspectionRequired: z.boolean().optional(),
    isEsdSensitive: z.boolean().optional(),
    isStockable: z.boolean().optional(),
    /**
     * A MERGE PATCH of the type-specific fields: a key sets that field, `null` removes it, and
     * a key left out keeps its stored value. The merged object is then validated against this
     * item type's shape in the service, so the result is exactly as strict as a create.
     *
     * `mpn` may be sent only unchanged — it is the part's identity (see above).
     */
    specs: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  });

// --- List query -------------------------------------------------------------

/**
 * `search` matches MPN, internal part number or description (case-insensitive
 * substring); `inStock` narrows to parts with at least one form actually holding
 * something; `packaging` to parts held in that form at all; `lowStock` to parts with any
 * form sitting below its own MOQ — the reorder list. Values arrive as strings, so numbers
 * are coerced and bounded, and the booleans are read from 'true'/'false' rather than
 * treating any present value as true (which would make `?inStock=false` mean its
 * opposite).
 */
const booleanFlag = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => (v === undefined ? undefined : v === 'true'));

export const listInventoryQuerySchema = z.object({
  search: z.string().trim().optional(),
  inStock: booleanFlag,
  packagingId: z.string().uuid().optional(),
  lowStock: booleanFlag,
  // Parts some project has stock reserved of.
  reserved: booleanFlag,
  // Components of one category. Other item types store none, so filtering drops them.
  category: materialCategoryCodeSchema.optional(),
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

// The MPN a part is about to be added with, looked up before it is saved.
export const mpnLookupQuerySchema = z.object({
  mpn: z.string().trim().min(1).max(200),
});

export type CreateInventoryItemInput = z.infer<typeof createInventoryItemSchema>;
export type UpdateInventoryItemInput = z.infer<typeof updateInventoryItemSchema>;
export type CreatePackagingInput = z.infer<typeof createPackagingSchema>;
export type UpdatePackagingInput = z.infer<typeof updatePackagingSchema>;
export type ListInventoryQuery = z.infer<typeof listInventoryQuerySchema>;
export type MpnLookupQuery = z.infer<typeof mpnLookupQuerySchema>;

// --- Responses --------------------------------------------------------------

export const inventoryPackagingSchema = z
  .object({
    id: z.string().uuid(),
    packagingId: z.string().uuid(),
    /** The form's NAME, resolved from `packagingId` — a uuid would make the client look it up. */
    packaging: z.string().nullable(),
    /** Projected from `specs.supplierPartNumber` when this material's type has one. */
    supplierPartNumber: z.string().nullable(),
    /** Type-specific packaging fields. A component's distributor SKU is not a board's panel count. */
    specs: z.record(z.string(), z.unknown()),

    moq: z.number().int().nullable(),
    leadTimeDays: z.number().int().nullable(),
    currency: z.enum(CURRENCIES),
    priceBreaks: priceBreaksSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('InventoryPackaging');

/** The fields an item carries whether or not its forms are loaded. */
const inventoryItemBase = {
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  // The catalog row this part resolved to, or null for one the catalog has never seen.
  // Present so a client can decide whether a datasheet/classification is available.
  componentId: z.string().uuid().nullable(),
  // Projected from `specs.mpn` for a component. Null for a board or an enclosure, which have
  // no manufacturer part number.
  mpn: z.string().nullable(),
  manufacturer: z.string().nullable(),
  materialCode: z.string(),
  // WHAT KIND of thing, and the discriminant for `specs` below.
  itemType: z.enum(MATERIAL_ITEM_TYPES),
  /**
   * The type-specific fields, shaped per `itemType`. Typed as an open record on the way OUT
   * rather than as the union: a response asserts what was stored, and a row written before a
   * shape gained a field must still be readable rather than failing to serialise.
   */
  specs: z.record(z.string(), z.unknown()),
  description: z.string().nullable(),
  name: z.string(),
  revision: z.string().nullable(),
  // The member who added the part, as { id, name } — resolved server-side so a list
  // doesn't have to fetch a member per row to render one. Null once that membership is
  // removed; `name` is separately nullable, since the membership can outlive the user's
  // name being set. Same shape as a project summary's creator.
  createdByMembership: z
    .object({ id: z.string().uuid(), name: z.string().nullable() })
    .nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
};

/**
 * The full record: storage, quality and classification policy. On the DETAIL shape only — the
 * list row is kept narrow on purpose (see `MaterialIdentityRow`), and none of this is rendered
 * in a table.
 *
 * The unit and the MSL level are returned resolved, not as bare ids, for the same reason the
 * creator is: a screen prints "Pieces" and "MSL 3", and making it fetch two masters to turn
 * uuids into words would be requests for something this read already has in reach.
 */
const materialPolicyShape = {
  baseUom: z.object({
    id: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    symbol: z.string(),
  }),
  trackingMethod: z.enum(ITEM_TRACKING_METHODS),
  shelfLifeApplicable: z.boolean(),
  shelfLifeDays: z.number().int().nullable(),
  minRemainingShelfLifeDays: z.number().int().nullable(),
  mslLevel: z
    .object({
      id: z.string().uuid(),
      code: z.string(),
      name: z.string(),
      floorLife: z.string(),
    })
    .nullable(),
  /**
   * The ITEM's own answer. For a catalogued part the catalogue's `components.rohs_status` is the
   * authority (see the column comment); this is what the org recorded, and is the only answer
   * an uncatalogued part has.
   */
  rohsStatus: z.enum(ROHS_STATUSES),
  hsnCode: z.string().nullable(),
  minStorageTemperatureC: z.number().nullable(),
  maxStorageTemperatureC: z.number().nullable(),
  inspectionRequired: z.boolean(),
  isEsdSensitive: z.boolean(),
  isStockable: z.boolean(),
  status: z.enum(ITEM_STATUSES),
};

export const inventoryItemSchema = z
  .object({
    ...inventoryItemBase,
    ...materialPolicyShape,
    packagings: z.array(inventoryPackagingSchema),
  })
  .openapi('InventoryItem');

/**
 * The list row. Carries the roll-ups the table actually renders — total units across
 * every form, and how many forms there are — computed in SQL so the list does not fetch
 * every packaging row just to add them up.
 */
export const inventoryItemSummarySchema = z
  .object({
    ...inventoryItemBase,
    totalStock: z.number().int(),
    /** Quality-cleared, in date, unblocked and our own: what could ship. */
    usableQty: z.number().int(),
    /** Held for projects by stock reservations. */
    reservedQty: z.number().int(),
    /** usable − reserved, never below zero: what a new job could still take. */
    freeQty: z.number().int(),
    packagingCount: z.number().int(),
    /** Bin codes holding a quantity of this part, joined for the list. Empty when none. */
    stockLocations: z.string(),
  })
  .openapi('InventoryItemSummary');

export const inventoryListSchema = z
  .object({
    items: z.array(inventoryItemSummarySchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('InventoryList');

/**
 * What adding a component with this MPN would do, worked out before it is saved: the part the
 * distributors know it as, and the category it would be filed under when none is picked.
 */
export const mpnLookupSchema = z
  .object({
    mpn: z.string(),
    // The org already holds this MPN: adding it again is refused, so the form can say so first.
    existingItem: z
      .object({ id: z.string().uuid(), materialCode: z.string(), name: z.string() })
      .nullable(),
    // The catalogue part, from the catalogue or a distributor; null when neither knows the MPN.
    part: z
      .object({
        componentId: z.string().uuid(),
        mpn: z.string(),
        manufacturer: z.string(),
        description: z.string().nullable(),
        datasheetUrl: z.string().nullable(),
        // The distributor's product photo; null when neither distributor gave one.
        imageUrl: z.string().nullable(),
        lifecycleStatus: z.string().nullable(),
      })
      .nullable(),
    // The distributor's category, top level first, so a filing can be traced to its mapping.
    distributorCategory: z
      .object({ source: z.enum(OFFER_PROVIDER_SOURCES), path: z.array(z.string()) })
      .nullable(),
    // Where the part is filed when the caller picks no category: always one, `Oth` at worst.
    category: z.object({ code: z.string(), name: z.string() }),
    // The distributors did not answer in time; a later lookup may still find the part.
    timedOut: z.boolean(),
  })
  .openapi('InventoryMpnLookup');

// --- Type-specific `specs` ---------------------------------------------------

/**
 * WHAT EACH KIND OF MATERIAL ACTUALLY HAS, keyed on `item_type`.
 *
 * `specs` is one jsonb column holding fields that differ per kind — a PCB's layer count means
 * nothing on a resistor, and a resistor's tolerance means nothing on an enclosure. One shape per
 * kind is what keeps that column from becoming a bag anything can be dropped into.
 *
 * `.strict()` on each is the point: an unknown key is REJECTED rather than stored. A typo like
 * `layer` for `layers` would otherwise be written, read back as absent, and silently ignored
 * forever. The database only checks that the column is a JSON object; the shape is checked here.
 */
const componentSpecs = z
  .object({
    // A component's manufacturer part number. A board and an enclosure have none, so it is not
    // a column on the material: only this shape accepts it.
    mpn: z.string().trim().min(1).max(200).optional(),
    /*
     * The material category code — Res, Cap, IC, or one the org added — that the IPN will print.
     * Only its shape is checked here; whether the org may use it is a lookup the service makes.
     * Optional on the way in because not every caller can know it (a part created at the gate, an
     * API client); the service fills it from the part's distributor category, else `Oth`, so every
     * stored component has one.
     */
    category: materialCategoryCodeSchema.optional(),
    /*
     * The manufacturer's datasheet, as a URL rather than an upload: the document lives on the
     * manufacturer's site, is revised there, and a copy taken today is a copy that goes stale
     * silently. Sourcing already carries one per catalogued part (`components.datasheet_url`);
     * this is for the parts nobody sourced — typed straight into the item master — which have
     * nowhere else to record it.
     */
    datasheetUrl: z.string().trim().url().max(2000).optional(),
    package: z.string().trim().max(60).optional(), // footprint: 0402, SOT-23, QFN-48
    mounting: z.enum(['smt', 'tht', 'press_fit']).optional(),
    pinCount: z.number().int().positive().optional(),
    value: z.string().trim().max(60).optional(), // "10k", "100nF"
    tolerancePercent: z.number().positive().optional(),
    voltageRatingV: z.number().positive().optional(),
    currentRatingA: z.number().positive().optional(),
    powerRatingW: z.number().positive().optional(),
  })
  .strict();

const pcbSpecs = z
  .object({
    // The one REQUIRED spec anywhere: a board without a layer count cannot be quoted or built,
    // and a null here would be a PCB nobody can price.
    layers: z.number().int().positive(),
    lengthMm: z.number().positive().optional(),
    widthMm: z.number().positive().optional(),
    thicknessMm: z.number().positive().optional(),
    baseMaterial: z.enum(['fr4', 'aluminium', 'rogers', 'polyimide']).optional(),
    surfaceFinish: z
      .enum(['hasl', 'hasl_lead_free', 'enig', 'osp', 'immersion_silver'])
      .optional(),
    copperWeightOz: z.number().positive().optional(),
    solderMaskColour: z.string().trim().max(30).optional(),
  })
  .strict();

const enclosureSpecs = z
  .object({
    material: z.enum(['abs', 'aluminium', 'steel', 'polycarbonate']).optional(),
    ipRating: z.string().trim().max(10).optional(), // IP65, IP67
    lengthMm: z.number().positive().optional(),
    widthMm: z.number().positive().optional(),
    heightMm: z.number().positive().optional(),
    mounting: z.enum(['wall', 'din_rail', 'panel', 'free_standing']).optional(),
    colour: z.string().trim().max(30).optional(),
  })
  .strict();

/*
 * The four kinds below carry only what tells one apart from another of its kind. Their revision
 * is the material's own `revision` column, and shelf life and storage temperature are material
 * policy columns, so neither is repeated here.
 */

// Something built from a BOM: a PCBA, a sub-assembly, a finished product.
const assemblySpecs = z
  .object({
    firmwareVersion: z.string().trim().max(40).optional(),
    lengthMm: z.number().positive().optional(),
    widthMm: z.number().positive().optional(),
    heightMm: z.number().positive().optional(),
    weightG: z.number().positive().optional(),
  })
  .strict();

const mechanicalSpecs = z
  .object({
    drawingNumber: z.string().trim().max(60).optional(),
    size: z.string().trim().max(60).optional(), // M3 x 10, 20 mm standoff
    material: z.string().trim().max(60).optional(), // steel, brass, nylon
    finish: z.string().trim().max(60).optional(), // zinc plated, anodised
  })
  .strict();

const consumableSpecs = z
  .object({
    // Decides how it is stored and handled, which is why it is a closed list and not free text.
    hazardClass: z
      .enum(['none', 'flammable', 'corrosive', 'toxic', 'irritant'])
      .optional(),
    safetyDataSheetUrl: z.string().trim().url().max(2000).optional(),
  })
  .strict();

const packingMaterialSpecs = z
  .object({
    material: z.string().trim().max(60).optional(), // corrugated board, PE foam
    esdProtection: z.enum(['none', 'dissipative', 'shielding']).optional(),
    lengthMm: z.number().positive().optional(),
    widthMm: z.number().positive().optional(),
    heightMm: z.number().positive().optional(),
  })
  .strict();

/**
 * The union, discriminated on `item_type` — the reason that column is a closed enum rather than a
 * per-org row. A discriminated union cannot key on a value the type system has never seen.
 *
 * Exported so the docs and any future consumer read the same definition, and kept beside the map
 * below so adding a kind is one entry in each rather than a search.
 */
export const materialSpecsSchema = z.discriminatedUnion('itemType', [
  z.object({ itemType: z.literal('component'), specs: componentSpecs }),
  z.object({ itemType: z.literal('pcb'), specs: pcbSpecs }),
  z.object({ itemType: z.literal('enclosure'), specs: enclosureSpecs }),
  z.object({ itemType: z.literal('assembly'), specs: assemblySpecs }),
  z.object({ itemType: z.literal('mechanical'), specs: mechanicalSpecs }),
  z.object({ itemType: z.literal('consumable'), specs: consumableSpecs }),
  z.object({ itemType: z.literal('packing_material'), specs: packingMaterialSpecs }),
]);

/**
 * The same shapes by key, which is what a request actually validates against: the create body is
 * FLAT (mpn, name, packagings, ...), so it cannot itself be a discriminated union. `superRefine`
 * on the create schema looks the shape up here and reports the failure under `specs`, which is
 * where the caller can see it.
 */
export const SPECS_BY_ITEM_TYPE = {
  component: componentSpecs,
  pcb: pcbSpecs,
  enclosure: enclosureSpecs,
  assembly: assemblySpecs,
  mechanical: mechanicalSpecs,
  consumable: consumableSpecs,
  packing_material: packingMaterialSpecs,
} as const satisfies Record<MaterialItemType, z.ZodTypeAny>;

/**
 * Packaging fields that are not shared by every material. Price, currency, MOQ and lead time
 * stay columns — every purchased form has them. What differs by type lives here.
 */
const componentPackagingSpecs = z
  .object({
    supplierPartNumber: z.string().trim().max(100).optional(),
    // Pieces this form usually holds — 5,000 on a reel. A hint, never a stock quantity.
    typicalQuantity: z.number().int().positive().optional(),
  })
  .strict();

const pcbPackagingSpecs = z
  .object({
    panelCount: z.number().int().positive().optional(),
    xOutAllowed: z.boolean().optional(),
  })
  .strict();

// What every boxed kind shares: an enclosure, an assembly, hardware, consumables and packing
// material are all bought or shipped by the carton.
const cartonPackagingSpecs = z
  .object({
    unitsPerCarton: z.number().int().positive().optional(),
  })
  .strict();

export const packagingSpecsSchema = z.discriminatedUnion('itemType', [
  z.object({ itemType: z.literal('component'), specs: componentPackagingSpecs }),
  z.object({ itemType: z.literal('pcb'), specs: pcbPackagingSpecs }),
  z.object({ itemType: z.literal('enclosure'), specs: cartonPackagingSpecs }),
  z.object({ itemType: z.literal('assembly'), specs: cartonPackagingSpecs }),
  z.object({ itemType: z.literal('mechanical'), specs: cartonPackagingSpecs }),
  z.object({ itemType: z.literal('consumable'), specs: cartonPackagingSpecs }),
  z.object({ itemType: z.literal('packing_material'), specs: cartonPackagingSpecs }),
]);

export const PACKAGING_SPECS_BY_ITEM_TYPE = {
  component: componentPackagingSpecs,
  pcb: pcbPackagingSpecs,
  enclosure: cartonPackagingSpecs,
  assembly: cartonPackagingSpecs,
  mechanical: cartonPackagingSpecs,
  consumable: cartonPackagingSpecs,
  packing_material: cartonPackagingSpecs,
} as const satisfies Record<MaterialItemType, z.ZodTypeAny>;
