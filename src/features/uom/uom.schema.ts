import {
  PORTAL_TYPES,
  UOM_CATEGORIES,
  UOM_DESCRIPTION_MAX_LENGTH,
  UOM_NAME_MAX_LENGTH,
  UOM_REQUEST_REASON_MAX_LENGTH,
  UOM_REQUEST_STATUSES,
  UOM_STATUSES,
  UOM_SYMBOL_MAX_LENGTH,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { uomSlugOf } from './uom.code.js';

/**
 * Request and response schemas for the platform-wide UOM list and organizations' requests for new
 * units.
 *
 * `code` is accepted nowhere below. It is derived from the name inside the create path
 * (`uomCodeOf`), so there is no field to supply one in and none to edit it with afterwards: it is
 * the value other rows name, and how a unit is addressed in the URL.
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

const reasonSchema = z.string().trim().min(1).max(UOM_REQUEST_REASON_MAX_LENGTH);

/** Create a unit (platform). Everything except the description is required: a unit with no
 *  category cannot be compared with anything, and one with no symbol cannot be printed. */
export const createUomSchema = z
  .object({
    name: nameSchema,
    symbol: symbolSchema,
    category: z.enum(UOM_CATEGORIES),
    description: descriptionSchema.optional(),
  })
  .strict();

/**
 * Edit a unit (platform). `status` is here because retirement IS an edit — nothing is ever
 * deleted, so `disabled` is the only way a unit leaves the picker, and `active` brings it back.
 *
 * `category` is NOT here, and `.strict()` refuses it rather than ignoring it: every quantity
 * already recorded in a unit was a count, or a weight, and re-filing the unit would re-file all of
 * them. A wrong category is fixed by disabling the unit and creating the right one.
 *
 * `name` is editable and the code does NOT follow it. Freezing the name instead would leave a
 * capitalisation fix needing a retire-and-recreate, and the replacement would collide with the
 * retired row's code ('Nos.' and 'Nos' slug the same) — a dead end.
 */
export const updateUomSchema = z
  .object({
    name: nameSchema.optional(),
    symbol: symbolSchema.optional(),
    // Nullable on purpose: `null` clears the help line, which `optional()` alone cannot express.
    description: descriptionSchema.nullish(),
    status: z.enum(UOM_STATUSES).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  });

/**
 * List the units (platform). `sort` orders by NAME, not by creation time: this list is a dropdown
 * someone scans with their eyes. The default page takes the whole list in one call — it is a few
 * dozen rows, and a picker that has to page through units is a picker nobody finishes.
 */
export const listUomsQuerySchema = z.object({
  // Matches the code, the name or the symbol — whichever of the three the person has in front
  // of them.
  search: z.string().trim().optional(),
  category: z.enum(UOM_CATEGORIES).optional(),
  status: z.enum(UOM_STATUSES).optional(),
  sort: z.enum(['asc', 'desc']).default('asc'),
  limit: z.coerce.number().int().min(1).max(200).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * List the units (neutral — any organization). No `status`: an organization sees ACTIVE units
 * only, because the list is what it picks from, and a disabled unit is by definition not
 * pickable. A document naming a disabled unit shows it through its own join, not through here.
 */
export const listActiveUomsQuerySchema = listUomsQuerySchema.omit({ status: true });

export type CreateUomInput = z.infer<typeof createUomSchema>;
export type UpdateUomInput = z.infer<typeof updateUomSchema>;
export type ListUomsQuery = z.infer<typeof listUomsQuerySchema>;
export type ListActiveUomsQuery = z.infer<typeof listActiveUomsQuerySchema>;

// --- Requests for a new unit ------------------------------------------------

/**
 * Ask the platform for a unit (any member of the org). The same shape a unit is created from, so
 * staff can approve it as asked; `reason` is optional because a unit like 'Sq. Dm' often explains
 * itself.
 */
export const createUomRequestSchema = z
  .object({
    name: nameSchema,
    symbol: symbolSchema,
    category: z.enum(UOM_CATEGORIES),
    reason: reasonSchema.optional(),
  })
  .strict();

/**
 * Approve a request (platform). Every field optional: an empty body creates the unit exactly as
 * asked. Staff may correct the name, symbol or category on the way — a spelling fix, a symbol
 * already taken — and the request keeps what was asked, while the unit is what was decided.
 */
export const approveUomRequestSchema = z
  .object({
    name: nameSchema.optional(),
    symbol: symbolSchema.optional(),
    category: z.enum(UOM_CATEGORIES).optional(),
    description: descriptionSchema.optional(),
  })
  .strict();

/** Reject a request (platform). The reason is required: it is the only answer the org gets. */
export const rejectUomRequestSchema = z.object({ reason: reasonSchema }).strict();

export const listUomRequestsQuerySchema = z.object({
  status: z.enum(UOM_REQUEST_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreateUomRequestInput = z.infer<typeof createUomRequestSchema>;
export type ApproveUomRequestInput = z.infer<typeof approveUomRequestSchema>;
export type RejectUomRequestInput = z.infer<typeof rejectUomRequestSchema>;
export type ListUomRequestsQuery = z.infer<typeof listUomRequestsQuerySchema>;

// --- Responses --------------------------------------------------------------

/** One unit of the platform-wide list. */
export const uomSchema = z
  .object({
    id: z.string().uuid(),
    // Derived from the name at creation and immutable: 'Nos' -> `uom-nos`. Unique across the
    // platform, and how a unit is addressed in a path.
    code: z.string(),
    name: z.string(),
    symbol: z.string(),
    category: z.enum(UOM_CATEGORIES),
    description: z.string().nullable(),
    status: z.enum(UOM_STATUSES),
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
 * A one-line summary of the list, for the header above it.
 *
 * Scoped by `search` and by NOTHING the caller filters on — in particular not by the `status` or
 * `category` filters, which are the very controls these numbers label. So `total` here DIFFERS from
 * `pagination.total` whenever such a filter is applied: the page is the filtered slice, these are
 * what there is to filter. (The neutral list is fixed to active units, and so are its counts.)
 */
export const uomCountsSchema = z
  .object({
    total: z.number().int(),
    active: z.number().int(),
    disabled: z.number().int(),
    // How many DISTINCT categories the list actually uses, not how many the system defines.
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

/**
 * A person on a request, for display. Null when the membership has since been removed.
 *
 * `portalType` is the face the membership belongs to. The request routes are portal-neutral, so a
 * member who holds only the vendor face can ask, and a customer-face member of the same org then
 * reads a `membershipId` from the other face — the face says so, so a client does not look that id
 * up among its own portal's members. A reviewer is always `platform`.
 */
const personRefSchema = z
  .object({
    membershipId: z.string().uuid(),
    name: z.string().nullable(),
    portalType: z.enum(PORTAL_TYPES),
  })
  .nullable();

/** One organization's request for a unit, and — once decided — what became of it. */
export const uomRequestSchema = z
  .object({
    id: z.string().uuid(),
    org: z.object({ id: z.string().uuid(), name: z.string().nullable() }),
    requestedBy: personRefSchema,
    // What the org ASKED for. An approval may have adjusted these; `uom` is what was created.
    name: z.string(),
    symbol: z.string(),
    category: z.enum(UOM_CATEGORIES),
    reason: z.string().nullable(),
    status: z.enum(UOM_REQUEST_STATUSES),
    reviewedBy: personRefSchema,
    reviewedAt: z.string().datetime().nullable(),
    // Set when `status` is `rejected` — the answer shown to the org.
    rejectReason: z.string().nullable(),
    // Set when `status` is `approved` — the unit the request became.
    uom: z.object({ id: z.string().uuid(), code: z.string() }).nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('UomRequest');

/** What an approval returns: the request, now approved, and the unit it created. */
export const uomRequestApprovalSchema = z
  .object({ request: uomRequestSchema, uom: uomSchema })
  .openapi('UomRequestApproval');

export const uomRequestListSchema = z
  .object({
    requests: z.array(uomRequestSchema),
    pagination: paginationSchema,
  })
  .openapi('UomRequestList');
