import {
  CATALOGUE_KINDS,
  CATALOGUE_REQUEST_REASON_MAX_LENGTH,
  CATALOGUE_REQUEST_STATUSES,
  PACKAGING_NAME_MAX_LENGTH,
  PACKAGING_SYMBOL_MAX_LENGTH,
  PORTAL_TYPES,
  UOM_CATEGORIES,
  UOM_DESCRIPTION_MAX_LENGTH,
  UOM_NAME_MAX_LENGTH,
  UOM_SYMBOL_MAX_LENGTH,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { packagingSchema } from '../packaging/packaging.schema.js';
import { uomSchema } from '../uom/uom.schema.js';

/**
 * Request and response schemas for catalogue requests — an organization asking the platform for an
 * entry its lists do not have.
 *
 * ONE endpoint serves both catalogues, discriminated on `kind`, because the ask is the same
 * conversation either way. What differs is what a unit needs and a packaging does not: a unit is
 * measured, so it carries a `category` and a tight symbol; a packaging is a container, so it has
 * neither.
 */

const reasonSchema = z.string().trim().min(1).max(CATALOGUE_REQUEST_REASON_MAX_LENGTH);

/** A requested UNIT: what it is called, what it prints, and what it measures. */
const uomRequestFields = z.object({
  kind: z.literal('uom'),
  name: z.string().trim().min(1).max(UOM_NAME_MAX_LENGTH),
  symbol: z.string().trim().min(1).max(UOM_SYMBOL_MAX_LENGTH),
  // Required, and the reason a unit request differs from a packaging one: a quantity is only
  // comparable with another when both name the same dimension.
  category: z.enum(UOM_CATEGORIES),
  reason: reasonSchema.optional(),
});

/**
 * A requested PACKAGING. No category — a box measures nothing — and the symbol is optional,
 * because it defaults to the name lower-cased ('Cut Tape' prints as 'cut tape').
 */
const packagingRequestFields = z.object({
  kind: z.literal('packaging'),
  name: z.string().trim().min(1).max(PACKAGING_NAME_MAX_LENGTH),
  symbol: z.string().trim().min(1).max(PACKAGING_SYMBOL_MAX_LENGTH).optional(),
  reason: reasonSchema.optional(),
});

/**
 * Ask the platform for a catalogue entry. A discriminated union rather than one loose object, so
 * `category` is required exactly where it means something and refused where it does not — as a
 * matter of type, not of runtime checking.
 */
export const createCatalogueRequestSchema = z.discriminatedUnion('kind', [
  uomRequestFields.strict(),
  packagingRequestFields.strict(),
]);

/**
 * Approve a request (platform). Every field optional: an empty body creates the entry exactly as
 * asked. `category` applies to a unit request only and is refused on a packaging one — see the
 * service, which knows the kind the id belongs to.
 */
export const approveCatalogueRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(PACKAGING_NAME_MAX_LENGTH).optional(),
    symbol: z.string().trim().min(1).max(PACKAGING_SYMBOL_MAX_LENGTH).optional(),
    category: z.enum(UOM_CATEGORIES).optional(),
    description: z.string().trim().max(UOM_DESCRIPTION_MAX_LENGTH).optional(),
  })
  .strict();

/** Reject a request (platform). The reason is required: it is the only answer the org gets. */
export const rejectCatalogueRequestSchema = z.object({ reason: reasonSchema }).strict();

export const listCatalogueRequestsQuerySchema = z.object({
  kind: z.enum(CATALOGUE_KINDS).optional(),
  status: z.enum(CATALOGUE_REQUEST_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreateCatalogueRequestInput = z.infer<typeof createCatalogueRequestSchema>;
export type ApproveCatalogueRequestInput = z.infer<typeof approveCatalogueRequestSchema>;
export type RejectCatalogueRequestInput = z.infer<typeof rejectCatalogueRequestSchema>;
export type ListCatalogueRequestsQuery = z.infer<typeof listCatalogueRequestsQuerySchema>;

// --- Responses --------------------------------------------------------------

/**
 * A person on a request. Null when the membership has since been removed.
 *
 * `portalType` is the face the membership belongs to. These routes are portal-neutral, so a member
 * who holds only the vendor face can ask, and a customer-face member of the same org then reads a
 * `membershipId` from the other face — the face says so, so a client does not look that id up
 * among its own portal's members. A reviewer is always `platform`.
 */
const personRefSchema = z
  .object({
    membershipId: z.string().uuid(),
    name: z.string().nullable(),
    portalType: z.enum(PORTAL_TYPES),
  })
  .nullable();

/** One organization's request, and — once decided — what became of it. */
export const catalogueRequestSchema = z
  .object({
    id: z.string().uuid(),
    // Which catalogue it is for. Decides whether `category` is set, and which list `created` names.
    kind: z.enum(CATALOGUE_KINDS),
    org: z.object({ id: z.string().uuid(), name: z.string().nullable() }),
    requestedBy: personRefSchema,
    // What the org ASKED for. An approval may have adjusted these; `created` is what exists.
    name: z.string(),
    symbol: z.string(),
    // Always null on a packaging request.
    category: z.enum(UOM_CATEGORIES).nullable(),
    reason: z.string().nullable(),
    status: z.enum(CATALOGUE_REQUEST_STATUSES),
    reviewedBy: personRefSchema,
    reviewedAt: z.string().datetime().nullable(),
    // Set when `status` is `rejected` — the answer shown to the org.
    rejectReason: z.string().nullable(),
    // Set when `status` is `approved`: the entry the request became, in the list `kind` names.
    created: z.object({ id: z.string().uuid(), code: z.string() }).nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('CatalogueRequest');

export const catalogueRequestListSchema = z
  .object({
    requests: z.array(catalogueRequestSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('CatalogueRequestList');

/**
 * What an approval returns: the request, now approved, and the entry it created — under `uom` or
 * `packaging`, whichever the request was for. The other is null, so a client reads the one its
 * `kind` names without guessing at a union.
 */
export const catalogueRequestApprovalSchema = z
  .object({
    request: catalogueRequestSchema,
    uom: uomSchema.nullable(),
    packaging: packagingSchema.nullable(),
  })
  .openapi('CatalogueRequestApproval');
