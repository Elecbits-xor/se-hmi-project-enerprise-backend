import {
  COMPONENT_PACKAGING_TYPES,
  CURRENCIES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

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
 * A packaging form's stock and pricing.
 *
 * `packaging` is a closed set, matching the `component_packaging` pg enum behind it: this
 * is the org's own declaration of the form it holds, and stock and price hang off it, so
 * an unrecognised value would be a pile nothing can price or reorder from. There is no
 * catch-all — a form that isn't listed is added to COMPONENT_PACKAGING_TYPES.
 */
const packagingInputShape = {
  packaging: z.enum(COMPONENT_PACKAGING_TYPES),
  supplierPartNumber: z.string().trim().max(100).optional(),
  stock: z.number().int().min(0),
  moq: z.number().int().positive().optional(),
  leadTimeDays: z.number().int().min(0).optional(),
  currency: z.enum(CURRENCIES),
  priceBreaks: priceBreaksSchema,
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
const uniquePackagingForms = <T extends { packaging: string }>(
  forms: T[],
  ctx: z.RefinementCtx,
): void => {
  const seen = new Set<string>();
  forms.forEach((form, i) => {
    if (seen.has(form.packaging)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [i, 'packaging'],
        message: `Duplicate packaging form '${form.packaging}' — each form may appear once`,
      });
    }
    seen.add(form.packaging);
  });
};

/**
 * Every field optional — a stock correction sends `stock` alone — but at least one must
 * be present, so an empty body is a 400 rather than a write that changes nothing and
 * still records an event saying it did.
 */
export const updatePackagingSchema = z
  .object({
    packaging: packagingInputShape.packaging.optional(),
    supplierPartNumber: packagingInputShape.supplierPartNumber,
    stock: z.number().int().min(0).optional(),
    moq: packagingInputShape.moq,
    leadTimeDays: packagingInputShape.leadTimeDays,
    currency: packagingInputShape.currency.optional(),
    priceBreaks: priceBreaksSchema.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  });

// --- Create / update item ---------------------------------------------------

/**
 * Create a stocked part, with at least one packaging form. Stock and price live on the
 * forms, so a part created without one would be an inventory row holding nothing at no
 * price — more forms are added afterwards via POST /items/:itemId/packagings.
 *
 * `internalPartNumber` is NOT accepted here — the server allocates it from the org's own
 * counter (IPN-000001, IPN-000002, …) inside the create transaction. That is what lets
 * stock arrive automatically from a vendor dispatch: an arriving part nobody has listed
 * still gets a number, where a required user-entered field would fail the delivery. It is
 * not editable afterwards either — see `updateInventoryItemSchema`.
 */
export const createInventoryItemSchema = z
  .object({
    mpn: z.string().trim().min(1).max(200),
    manufacturer: z.string().trim().max(200).optional(),
    description: z.string().trim().max(2000).optional(),
    location: z.string().trim().max(200).optional(),
    // At least one form, and at most one row per form. A part with no form has no stock
    // and no price, so it is a row nothing can answer a question about; two "cut tape"
    // entries is one pile described twice, with two conflicting counts.
    packagings: z
      .array(createPackagingSchema)
      .min(1)
      .max(20)
      .superRefine(uniquePackagingForms),
  })
  .strict();

/**
 * Only the descriptive fields are editable. Both identifiers are deliberately absent:
 *
 *  - `internalPartNumber` is allocated by the server from the org's gap-free counter, so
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
    location: z.string().trim().max(200).nullish(),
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
  packaging: z.enum(COMPONENT_PACKAGING_TYPES).optional(),
  lowStock: booleanFlag,
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const listEventsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreateInventoryItemInput = z.infer<typeof createInventoryItemSchema>;
export type UpdateInventoryItemInput = z.infer<typeof updateInventoryItemSchema>;
export type CreatePackagingInput = z.infer<typeof createPackagingSchema>;
export type UpdatePackagingInput = z.infer<typeof updatePackagingSchema>;
export type ListInventoryQuery = z.infer<typeof listInventoryQuerySchema>;
export type ListEventsQuery = z.infer<typeof listEventsQuerySchema>;

// --- Responses --------------------------------------------------------------

export const inventoryPackagingSchema = z
  .object({
    id: z.string().uuid(),
    packaging: z.enum(COMPONENT_PACKAGING_TYPES),
    supplierPartNumber: z.string().nullable(),
    stock: z.number().int(),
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
  mpn: z.string(),
  manufacturer: z.string().nullable(),
  internalPartNumber: z.string(),
  description: z.string().nullable(),
  location: z.string().nullable(),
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

export const inventoryItemSchema = z
  .object({
    ...inventoryItemBase,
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
    packagingCount: z.number().int(),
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
 * One entry in a part's history. `actor` is null for the automatic path — nobody
 * authored it — which is what the UI renders as the "System" badge, so the client needs
 * no separate flag to tell the two entry routes apart.
 */
export const inventoryItemEventSchema = z
  .object({
    id: z.string().uuid(),
    eventType: z.string(),
    actor: z
      .object({ membershipId: z.string().uuid(), name: z.string().nullable() })
      .nullable(),
    details: z.unknown().nullable(),
    note: z.string().nullable(),
    createdAt: z.string().datetime(),
  })
  .openapi('InventoryItemEvent');

export const inventoryEventListSchema = z
  .object({
    events: z.array(inventoryItemEventSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('InventoryEventList');
