import {
  UOM_CATEGORIES,
  UOM_DESCRIPTION_MAX_LENGTH,
  UOM_NAME_MAX_LENGTH,
  UOM_STATUSES,
  UOM_SYMBOL_MAX_LENGTH,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { uomSlugOf } from './uom.code.js';

/**
 * Request and response schemas for the per-org UOM master.
 *
 * `code` is accepted nowhere below. It is derived from the name inside the create path
 * (`uomCodeOf`), so there is no field to supply one in and none to edit it with afterwards —
 * the same reasoning as `plants.plant_code`, for a stronger reason: this code is the value
 * order lines, invoice lines and stock figures store, and it is how a unit is addressed in the
 * URL.
 */

/**
 * A name has to survive being slugged into a code, which 'Nos' does and '###' does not. Checking
 * it here rather than letting the insert fail turns an opaque constraint violation into a
 * sentence that says what is wrong with the name.
 */
const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(UOM_NAME_MAX_LENGTH)
  .refine(
    (name) => uomSlugOf(name).length > 0,
    'Name must contain at least one letter or digit',
  );

/**
 * The printed symbol, NOT lower-cased or otherwise normalised: unit symbols are case-sensitive
 * by definition — `m` is a metre where `M` is the mega prefix — so folding here would merge two
 * different units, and the table's uniqueness is on the exact text for the same reason.
 */
const symbolSchema = z.string().trim().min(1).max(UOM_SYMBOL_MAX_LENGTH);

const descriptionSchema = z.string().trim().max(UOM_DESCRIPTION_MAX_LENGTH);

/** Create a unit. Everything except the description is required: a unit with no category cannot
 *  be compared with anything, and one with no symbol cannot be printed. */
export const createUomSchema = z
  .object({
    name: nameSchema,
    symbol: symbolSchema,
    category: z.enum(UOM_CATEGORIES),
    description: descriptionSchema.optional(),
  })
  .strict();

/**
 * Edit a unit. `status` is here because retirement IS an edit — nothing is ever deleted, so
 * `disabled` is the only way a unit leaves the picker.
 *
 * `name` is editable and the code does NOT follow it. Freezing the name instead would leave a
 * capitalisation fix needing a retire-and-recreate, and the replacement would collide with the
 * retired row's code ('Nos.' and 'Nos' slug the same) — a dead end. So a rename is allowed and
 * the code stays the snapshot it always was.
 */
export const updateUomSchema = z
  .object({
    name: nameSchema.optional(),
    symbol: symbolSchema.optional(),
    category: z.enum(UOM_CATEGORIES).optional(),
    // Nullable on purpose: `null` clears the help line, which `optional()` alone cannot express.
    description: descriptionSchema.nullish(),
    status: z.enum(UOM_STATUSES).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  });

/**
 * List the master. `sort` orders by NAME, not by creation time: this list is a dropdown someone
 * scans with their eyes, and 'which unit was added first' is not a question anyone asks of a
 * catalogue. Ascending by default for the same reason.
 *
 * No default `status` filter. A client rendering a picker passes `status=active`; one rendering a
 * historical line needs the disabled unit it names to still resolve, and a default that hid it
 * would make that lookup fail.
 */
export const listUomsQuerySchema = z.object({
  // Matches the code, the name or the symbol — whichever of the three the person has in front
  // of them.
  search: z.string().trim().optional(),
  category: z.enum(UOM_CATEGORIES).optional(),
  status: z.enum(UOM_STATUSES).optional(),
  sort: z.enum(['asc', 'desc']).default('asc'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreateUomInput = z.infer<typeof createUomSchema>;
export type UpdateUomInput = z.infer<typeof updateUomSchema>;
export type ListUomsQuery = z.infer<typeof listUomsQuerySchema>;

// --- Responses --------------------------------------------------------------

/**
 * A membership rendered for display: the id a client acts with, plus the name it shows. Resolved
 * server-side so a list does not fetch a member per row, and null where the membership has been
 * removed — the name is separately nullable, since a membership can outlive the user having set a
 * full name.
 */
const membershipRefSchema = z
  .object({ id: z.string().uuid(), name: z.string().nullable() })
  .nullable();

/** One unit of the org's master. */
export const uomSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    // Derived from the name at creation and immutable: 'Nos' -> `uom-nos`. Unique within the org,
    // and the value a line stores, so this — not `id` — is what a client passes back.
    code: z.string(),
    name: z.string(),
    symbol: z.string(),
    category: z.enum(UOM_CATEGORIES),
    description: z.string().nullable(),
    status: z.enum(UOM_STATUSES),
    createdByMembership: membershipRefSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('Uom');

const paginationSchema = z.object({
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});

/**
 * A one-line summary of the org's master, for the header above the list.
 *
 * Scoped by `search` and by NOTHING else — in particular not by the `status` or `category` filters,
 * which are the very controls these numbers label: a breakdown narrowed by the current selection
 * could only ever report that selection back, with no way to see that three disabled units exist. So
 * `total` here counts every unit matching the search and DIFFERS from `pagination.total` whenever a
 * status or category filter is applied: the page is the filtered slice, these are what there is to
 * filter.
 */
export const uomCountsSchema = z
  .object({
    total: z.number().int(),
    active: z.number().int(),
    disabled: z.number().int(),
    // How many DISTINCT categories the master actually uses, not how many the system defines — an
    // org with only Nos, Kg and Reel reports 3, however many categories exist to choose from.
    categories: z.number().int(),
  })
  .openapi('UomCounts');

export const uomListSchema = z
  .object({
    uoms: z.array(uomSchema),
    counts: uomCountsSchema,
    pagination: paginationSchema,
  })
  .openapi('UomList');
