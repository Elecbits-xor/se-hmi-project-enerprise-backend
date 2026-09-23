import { PLANT_STATUSES, WAREHOUSE_STATUSES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
// The address shape is billing's — a facility reports the same `addresses` row the address
// endpoints do, so it reuses that schema instead of describing the table a second time.
import { addressSchema } from '../billing/billing.schema.js';

/**
 * Request and response schemas for facilities (plants and warehouses).
 *
 * Neither code is accepted anywhere below. `plant_code` and `warehouse_code` are allocated
 * from the org's own counters inside the inserting transaction, so there is no field a
 * caller could supply one in and none to edit it with afterwards — the same reasoning as
 * `inventory_items.internal_part_number`.
 */

/**
 * An IANA zone name, checked by asking the platform rather than by pattern: 'Asia/Kolkata'
 * and 'Asia/Calcutta' are both real and 'Asia/Bangalore' is not, which no regex knows.
 * Worth validating at the boundary because the value silently decides where a shift
 * boundary falls — a typo here makes "today's receipts" quietly wrong for one site.
 */
const isIanaTimeZone = (value: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

const timezoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isIanaTimeZone, 'Not a recognised IANA time zone (e.g. Asia/Kolkata)');

/**
 * Free text about the facility — access instructions, a shutdown week, a 3PL's reference.
 * Bounded at the same 2000 characters every other `note` in this API uses, so a paste of a
 * whole email is refused at the boundary rather than stored.
 */
const noteSchema = z.string().trim().max(2000);

// --- Plants -----------------------------------------------------------------

/**
 * Create a site. `name` is the only field anyone must supply: a plant is often created
 * during onboarding before its address is known or a manager has been hired, and requiring
 * either would make the automatic path impossible.
 */
export const createPlantSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    // An existing address row of this org, reused rather than copied so the site can serve
    // as an inbound PO's ship-to. Tenancy is checked by the service.
    addressId: z.string().uuid().optional(),
    timezone: timezoneSchema.optional(),
    // A membership of this org — not a user id and not a name, so notifications and
    // permissions resolve against the same identity as everything else.
    managerMembershipId: z.string().uuid().optional(),
    note: noteSchema.optional(),

    /**
     * Buildings to take onto the new site, by id. The link itself lives on the building
     * (`warehouses.plant_id`), so this adds no second way to record it — it is the
     * onboarding form's convenience for a site whose buildings are already captured,
     * doing in one call what creating the plant and then PATCHing each building does.
     *
     * Only an unattached, live building of this org is accepted. One already standing on
     * another site is refused rather than moved, because moving a building is a decision
     * with its own endpoint and not a side effect of creating a site.
     *
     * An empty array means the same as omitting the field, so a form with a multi-select
     * that nobody touched is not a 400. Bounded at 50 because the list becomes one `IN`
     * predicate and one UPDATE, and a site commissioned with more buildings than that in
     * a single call is a paste rather than a plan.
     */
    warehouseIds: z.array(z.string().uuid()).max(50).optional(),
  })
  .strict();

/**
 * Edit a site. `status` is here because retirement IS an edit — nothing is ever deleted,
 * so `disabled` is the only way a site leaves service.
 *
 * The nullable fields are nullable on purpose: sending `null` clears the link (a manager
 * has left, an address was wrong), which an `optional()`-only field cannot express.
 */
export const updatePlantSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    addressId: z.string().uuid().nullish(),
    timezone: timezoneSchema.nullish(),
    managerMembershipId: z.string().uuid().nullish(),
    // `null` clears the note; omitting it leaves whatever is there.
    note: noteSchema.nullish(),
    status: z.enum(PLANT_STATUSES).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  });

export const listPlantsQuerySchema = z.object({
  // Matches the code or the name — a storekeeper searches by what is on the sign or on
  // the label, and which of the two they typed is not worth asking.
  search: z.string().trim().optional(),
  status: z.enum(PLANT_STATUSES).optional(),
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

// --- Warehouses -------------------------------------------------------------

/**
 * Create a building. `plantId` is optional because a 3PL, bonded or rented offsite
 * warehouse belongs to no site of ours and still has to be recordable.
 *
 * There is no `parentWarehouseId`: buildings do not nest yet (docs/32 §3.5 designs it, and
 * it is not settled), so a warehouse is a flat child of its plant or of nothing.
 */
export const createWarehouseSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    plantId: z.string().uuid().optional(),
    // Its own address only when the building is not at its plant's gate; a plantless
    // warehouse is the case that must set one, since it has nothing to inherit.
    addressId: z.string().uuid().optional(),
    managerMembershipId: z.string().uuid().optional(),
    note: noteSchema.optional(),
  })
  .strict();

/**
 * Edit a building, including moving it between sites: `plantId` is editable, and `null`
 * detaches it (the building leaves our sites and becomes an offsite one).
 */
export const updateWarehouseSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    plantId: z.string().uuid().nullish(),
    addressId: z.string().uuid().nullish(),
    managerMembershipId: z.string().uuid().nullish(),
    note: noteSchema.nullish(),
    status: z.enum(WAREHOUSE_STATUSES).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  });

/**
 * `plantId` narrows to one site's buildings — what the plant page lists. Values arrive as
 * strings, so the numbers are coerced and bounded.
 */
export const listWarehousesQuerySchema = z.object({
  search: z.string().trim().optional(),
  status: z.enum(WAREHOUSE_STATUSES).optional(),
  plantId: z.string().uuid().optional(),
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreatePlantInput = z.infer<typeof createPlantSchema>;
export type UpdatePlantInput = z.infer<typeof updatePlantSchema>;
export type ListPlantsQuery = z.infer<typeof listPlantsQuerySchema>;
export type CreateWarehouseInput = z.infer<typeof createWarehouseSchema>;
export type UpdateWarehouseInput = z.infer<typeof updateWarehouseSchema>;
export type ListWarehousesQuery = z.infer<typeof listWarehousesQuerySchema>;

// --- Responses --------------------------------------------------------------

/**
 * A membership rendered for display: the id a client acts with, plus the name it shows.
 * Resolved server-side so a list does not fetch a member per row, and null where the
 * membership has been removed — the name is separately nullable, since a membership can
 * outlive the user having set a full name.
 */
const membershipRefSchema = z
  .object({ id: z.string().uuid(), name: z.string().nullable() })
  .nullable();

/** What every facility row carries, whichever of the two it is. */
const facilityBase = {
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  name: z.string(),
  addressId: z.string().uuid().nullable(),
  /**
   * The address itself, joined and resolved, not just its id — a site or a building is shown
   * on a card with where it is, and a list of twenty would otherwise be twenty more requests.
   * `addressId` is kept alongside it because that is the field a PATCH sends; this is the
   * read-only expansion of it, and null when the facility has no address recorded yet.
   *
   * Deliberately the SAME `Address` component the address endpoints return, rather than a
   * facility-shaped copy of it: one table, one documented shape, and a column added to
   * `addresses` appears here without anyone remembering to add it twice.
   */
  address: addressSchema.nullable(),
  // Free text about this facility, null when nobody wrote any. Not searchable — see the column
  // comment in src/db/schema/facilities.ts.
  note: z.string().nullable(),
  manager: membershipRefSchema,
  createdByMembership: membershipRefSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
};

export const plantSchema = z
  .object({
    ...facilityBase,
    // Server-allocated and immutable: PLT-001.
    plantCode: z.string(),
    // Null = fall back to the org default.
    timezone: z.string().nullable(),
    status: z.enum(PLANT_STATUSES),
  })
  .openapi('Plant');

/**
 * The list row. `warehouseCount` is the question asked of a site before retiring it —
 * counted in SQL, over live buildings only, so a page of sites does not fetch their
 * buildings to length an array.
 */
export const plantSummarySchema = plantSchema
  .extend({ activeWarehouseCount: z.number().int() })
  .openapi('PlantSummary');

const paginationSchema = z.object({
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});

export const plantListSchema = z
  .object({ plants: z.array(plantSummarySchema), pagination: paginationSchema })
  .openapi('PlantList');

export const warehouseSchema = z
  .object({
    ...facilityBase,
    // Server-allocated and immutable: WH-002.
    warehouseCode: z.string(),
    // Null = a building on no site of ours (3PL, bonded, offsite).
    plantId: z.string().uuid().nullable(),
    status: z.enum(WAREHOUSE_STATUSES),
  })
  .openapi('Warehouse');

export const warehouseListSchema = z
  .object({ warehouses: z.array(warehouseSchema), pagination: paginationSchema })
  .openapi('WarehouseList');
