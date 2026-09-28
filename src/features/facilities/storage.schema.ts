import {
  BIN_PURPOSES,
  STORAGE_LOCATION_STATUSES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Request and response schemas for the storage grid: zone → aisle → rack → shelf → bin.
 *
 * Part of the facilities module rather than a feature of its own: a bin is the bottom of the
 * same geography a plant is the top of, and the two halves share the code allocator, the
 * tenancy checks and the retire-never-delete rule. Its own file set (`storage.*`) because the
 * grid is five levels of its own, and mixing them into `facilities.*` would make both
 * unreadable.
 *
 * Three rules shape every schema below, and they are the same five times over:
 *
 * 1. **No code is accepted anywhere.** Each level's code is allocated from the org's own
 *    counter (ZN-001, AI-004, BIN-000412) inside the inserting transaction, so there is no
 *    field to supply one in and none to edit it with afterwards.
 * 2. **`warehouseId` is required on create and absent from every update.** A bin is bolted
 *    into a building; moving it to another one is not an edit to this row, it is a different
 *    physical location with its own label.
 * 3. **At most one ancestor.** Levels are skippable — a floor-stacked bulk area is
 *    warehouse → zone → bin — so a row may name one ancestor or none, and naming two would
 *    give "where is this" two answers that disagree. The database enforces it too
 *    (`*_one_parent_chk`); this is the boundary that explains it.
 */

const nameField = z.string().trim().min(1).max(200);

/**
 * A measurement the DB stores as `numeric(_, 2)`. `multipleOf` is what makes the rejection
 * honest: Postgres would silently round 23.456 to 23.46, so a third decimal is refused at
 * the boundary rather than quietly altered on the way in.
 */
const twoDecimals = (min: number, max: number) =>
  z.number().min(min).max(max).multipleOf(0.01);

/** Millimetres, integer: the grid is measured with a tape, and integers keep sorting and
 *  arithmetic exact. 100_000 mm = 100 m, past any building this describes. */
const millimetres = z.number().int().min(1).max(100_000);

const statusField = z.enum(STORAGE_LOCATION_STATUSES);

/** Shared by every list endpoint. Values arrive as strings, so numbers are coerced. */
const listQueryBase = {
  search: z.string().trim().optional(),
  status: statusField.optional(),
  // The building to look inside. Optional rather than required so a client can sweep the
  // whole org (an admin export), but in practice every screen passes one.
  warehouseId: z.string().uuid().optional(),
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
};

/** Every update must change something; an empty body is a 400 rather than a silent no-op. */
const notEmpty = {
  message: 'At least one field must be provided',
} as const;

const AT_MOST_ONE_PARENT = 'A storage location may name at most one parent';

// --- Zones ------------------------------------------------------------------

/**
 * Create a zone — a functional area of a building (receiving, raw store, WIP, quarantine).
 * The environment fields live here because that is how an electronics store is actually
 * partitioned, and because put-away has to be able to ask a location whether it is
 * ESD-protected or dry before writing a moisture-sensitive part into it.
 *
 * A zone hangs straight off its warehouse — nothing sits between them — so it takes no
 * ancestor id at all.
 */
export const createZoneSchema = z
  .object({
    warehouseId: z.string().uuid(),
    name: nameField,
    isEsdProtected: z.boolean().optional(),
    // Both ends of the band rather than one "controlled" flag: the number is what an audit
    // asks for and what an excursion is judged against. -273.15 is the physical floor.
    minTemperatureC: twoDecimals(-273.15, 999.99).optional(),
    maxTemperatureC: twoDecimals(-273.15, 999.99).optional(),
    maxRelativeHumidityPercent: twoDecimals(0, 100).optional(),
  })
  .strict()
  // A band that reads backwards is a data-entry slip, and one caught here names the fields
  // instead of surfacing as the DB's check-constraint failure. Only a pair that is BOTH
  // present is compared — an open-ended band ("keep above 15°C") is a real instruction.
  .refine(
    (body) =>
      body.minTemperatureC == null ||
      body.maxTemperatureC == null ||
      body.minTemperatureC <= body.maxTemperatureC,
    { message: 'Min temperature (°C) must not exceed max temperature (°C)' },
  );

export const updateZoneSchema = z
  .object({
    name: nameField.optional(),
    isEsdProtected: z.boolean().optional(),
    // `null` clears the limit — the area has been taken off temperature control.
    minTemperatureC: twoDecimals(-273.15, 999.99).nullish(),
    maxTemperatureC: twoDecimals(-273.15, 999.99).nullish(),
    maxRelativeHumidityPercent: twoDecimals(0, 100).nullish(),
    status: statusField.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, notEmpty)
  // Only the pair sent together can be compared here: raising a minimum past a maximum
  // already in the row is caught by the DB's check constraint, which is the only place that
  // sees both values at once.
  .refine(
    (body) =>
      body.minTemperatureC == null ||
      body.maxTemperatureC == null ||
      body.minTemperatureC <= body.maxTemperatureC,
    { message: 'Min temperature (°C) must not exceed max temperature (°C)' },
  );

export const listZonesQuerySchema = z.object({ ...listQueryBase });

// --- Aisles -----------------------------------------------------------------

/**
 * Create an aisle — a walkway between runs of racking. The level that exists for NAVIGATION:
 * nothing is booked to an aisle, but the order a picker walks them is what makes a pick list
 * a route instead of a list.
 */
export const createAisleSchema = z
  .object({
    warehouseId: z.string().uuid(),
    // Omitted = this building is not divided into zones.
    zoneId: z.string().uuid().optional(),
    name: nameField,
    // Walk order, low first. Sparse by convention (10, 20, 30…) so an aisle can be inserted
    // between two existing ones without renumbering the floor.
    traversalSequence: z.number().int().min(0).max(100_000).optional(),
  })
  .strict();

export const updateAisleSchema = z
  .object({
    name: nameField.optional(),
    // Re-parenting: a value moves the aisle into that zone, `null` detaches it to hang
    // directly off the building.
    zoneId: z.string().uuid().nullish(),
    traversalSequence: z.number().int().min(0).max(100_000).nullish(),
    status: statusField.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, notEmpty);

export const listAislesQuerySchema = z.object({
  ...listQueryBase,
  zoneId: z.string().uuid().optional(),
});

// --- Racks ------------------------------------------------------------------

/**
 * Create a rack — a bay of racking, a cabinet, a cupboard. Carries the LOAD RATING, because
 * that is a property of the steel rather than of the shelf plate or the bin on it.
 *
 * May hang off an aisle, off a zone (a lone cabinet in a quarantine area), or off the
 * building itself — one of those, not two.
 */
export const createRackSchema = z
  .object({
    warehouseId: z.string().uuid(),
    aisleId: z.string().uuid().optional(),
    zoneId: z.string().uuid().optional(),
    name: nameField,
    maxLoadKg: twoDecimals(0.01, 99_999_999.99).optional(),
  })
  .strict()
  .refine((body) => [body.aisleId, body.zoneId].filter((v) => v != null).length <= 1, {
    message: AT_MOST_ONE_PARENT,
  });

/**
 * Edit a rack. Sending ANY ancestor field replaces the whole parent reference: the ancestor
 * fields omitted from that body are cleared, so `{ aisleId }` moves a zone-parented rack
 * under the aisle rather than leaving it claiming both. Without that rule a move would have
 * to be two requests, and the intermediate state is exactly what the at-most-one check
 * rejects.
 */
export const updateRackSchema = z
  .object({
    name: nameField.optional(),
    aisleId: z.string().uuid().nullish(),
    zoneId: z.string().uuid().nullish(),
    maxLoadKg: twoDecimals(0.01, 99_999_999.99).nullish(),
    status: statusField.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, notEmpty)
  .refine((body) => [body.aisleId, body.zoneId].filter((v) => v != null).length <= 1, {
    message: AT_MOST_ONE_PARENT,
  });

export const listRacksQuerySchema = z.object({
  ...listQueryBase,
  aisleId: z.string().uuid().optional(),
  zoneId: z.string().uuid().optional(),
});

// --- Shelves ----------------------------------------------------------------

/**
 * Create a shelf — one level of a rack. Its own row because a picker is told a level, a label
 * is printed per level, and the two things that vary between them (height off the floor, what
 * the plate will take) are what decide whether a heavy reel may go there.
 */
export const createShelfSchema = z
  .object({
    warehouseId: z.string().uuid(),
    rackId: z.string().uuid().optional(),
    aisleId: z.string().uuid().optional(),
    zoneId: z.string().uuid().optional(),
    name: nameField,
    // Counting up from 1 at the bottom. Separate from the code because the code is a label
    // in a per-org series and this is a position — "the third level" must be answerable
    // without parsing text.
    levelNumber: z.number().int().min(1).max(200).optional(),
    heightFromFloorMm: z.number().int().min(0).max(100_000).optional(),
    maxLoadKg: twoDecimals(0.01, 99_999_999.99).optional(),
  })
  .strict()
  .refine(
    (body) =>
      [body.rackId, body.aisleId, body.zoneId].filter((v) => v != null).length <= 1,
    { message: AT_MOST_ONE_PARENT },
  );

export const updateShelfSchema = z
  .object({
    name: nameField.optional(),
    rackId: z.string().uuid().nullish(),
    aisleId: z.string().uuid().nullish(),
    zoneId: z.string().uuid().nullish(),
    levelNumber: z.number().int().min(1).max(200).nullish(),
    heightFromFloorMm: z.number().int().min(0).max(100_000).nullish(),
    maxLoadKg: twoDecimals(0.01, 99_999_999.99).nullish(),
    status: statusField.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, notEmpty)
  .refine(
    (body) =>
      [body.rackId, body.aisleId, body.zoneId].filter((v) => v != null).length <= 1,
    { message: AT_MOST_ONE_PARENT },
  );

export const listShelvesQuerySchema = z.object({
  ...listQueryBase,
  rackId: z.string().uuid().optional(),
  aisleId: z.string().uuid().optional(),
  zoneId: z.string().uuid().optional(),
});

// --- Bins -------------------------------------------------------------------

/**
 * Create a bin — the ATOMIC location, the narrowest thing a quantity can be booked to. Every
 * level above it is structure; this is where material physically is, and the code printed on
 * it is what a scanner reads.
 */
export const createBinSchema = z
  .object({
    warehouseId: z.string().uuid(),
    shelfId: z.string().uuid().optional(),
    rackId: z.string().uuid().optional(),
    aisleId: z.string().uuid().optional(),
    zoneId: z.string().uuid().optional(),
    name: nameField,
    /*
     * WHAT THE BIN IS FOR — a routing hint, never an eligibility rule.
     *
     * It is what lets the system find a shelf on its own: the bin an NCR condemns stock into,
     * the dock a receipt posts to. Optional because most bins are ordinary storage and marking
     * every one would be noise; absent reads as storage.
     *
     * `isSystemDefault` is deliberately NOT settable here. One bin per purpose per warehouse is
     * the system's own, chosen at provisioning, and a caller able to nominate a second would
     * leave `resolveSystemBin` picking between two.
     */
    purpose: z.enum(BIN_PURPOSES).optional(),
    // Internal clear dimensions. Optional because a "bin" is often a marked floor square or a
    // drawer slot nobody has measured; where they are known they answer "will this reel fit"
    // before a picker walks there.
    lengthMm: millimetres.optional(),
    widthMm: millimetres.optional(),
    heightMm: millimetres.optional(),
    // Defaults to false in the column: a single-part bin is what makes a blind cycle count
    // meaningful, so mixing is a decision taken for bulk consumables, not the assumption.
    allowsMixedItems: z.boolean().optional(),
  })
  .strict()
  .refine(
    (body) =>
      [body.shelfId, body.rackId, body.aisleId, body.zoneId].filter((v) => v != null)
        .length <= 1,
    { message: AT_MOST_ONE_PARENT },
  );

export const updateBinSchema = z
  .object({
    name: nameField.optional(),
    // Nullable: a bin marked in error can be returned to plain storage.
    purpose: z.enum(BIN_PURPOSES).nullish(),
    shelfId: z.string().uuid().nullish(),
    rackId: z.string().uuid().nullish(),
    aisleId: z.string().uuid().nullish(),
    zoneId: z.string().uuid().nullish(),
    lengthMm: millimetres.nullish(),
    widthMm: millimetres.nullish(),
    heightMm: millimetres.nullish(),
    allowsMixedItems: z.boolean().optional(),
    status: statusField.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, notEmpty)
  .refine(
    (body) =>
      [body.shelfId, body.rackId, body.aisleId, body.zoneId].filter((v) => v != null)
        .length <= 1,
    { message: AT_MOST_ONE_PARENT },
  );

export const listBinsQuerySchema = z.object({
  ...listQueryBase,
  shelfId: z.string().uuid().optional(),
  rackId: z.string().uuid().optional(),
  aisleId: z.string().uuid().optional(),
  zoneId: z.string().uuid().optional(),
});

export type CreateZoneInput = z.infer<typeof createZoneSchema>;
export type UpdateZoneInput = z.infer<typeof updateZoneSchema>;
export type ListZonesQuery = z.infer<typeof listZonesQuerySchema>;
export type CreateAisleInput = z.infer<typeof createAisleSchema>;
export type UpdateAisleInput = z.infer<typeof updateAisleSchema>;
export type ListAislesQuery = z.infer<typeof listAislesQuerySchema>;
export type CreateRackInput = z.infer<typeof createRackSchema>;
export type UpdateRackInput = z.infer<typeof updateRackSchema>;
export type ListRacksQuery = z.infer<typeof listRacksQuerySchema>;
export type CreateShelfInput = z.infer<typeof createShelfSchema>;
export type UpdateShelfInput = z.infer<typeof updateShelfSchema>;
export type ListShelvesQuery = z.infer<typeof listShelvesQuerySchema>;
export type CreateBinInput = z.infer<typeof createBinSchema>;
export type UpdateBinInput = z.infer<typeof updateBinSchema>;
export type ListBinsQuery = z.infer<typeof listBinsQuerySchema>;

// --- Responses --------------------------------------------------------------

/**
 * The membership that created the row, with its name resolved server-side so a list does not
 * fetch a member per row. Null where the membership has been removed; the name is separately
 * nullable, since a membership can outlive the user having set a full name.
 */
const membershipRefSchema = z
  .object({ id: z.string().uuid(), name: z.string().nullable() })
  .nullable();

/** What every storage row carries, whichever level it is. */
const storageBase = {
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  // The one ancestor that always exists, and the one that never changes.
  warehouseId: z.string().uuid(),
  name: z.string(),
  status: statusField,
  createdByMembership: membershipRefSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
};

const pagination = z.object({
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});

export const zoneSchema = z
  .object({
    ...storageBase,
    zoneCode: z.string(),
    isEsdProtected: z.boolean(),
    // Numbers, not the strings the driver hands back for `numeric` — a client compares these
    // against a reading, and a string would compare lexically.
    minTemperatureC: z.number().nullable(),
    maxTemperatureC: z.number().nullable(),
    maxRelativeHumidityPercent: z.number().nullable(),
  })
  .openapi('Zone');

export const zoneListSchema = z
  .object({ zones: z.array(zoneSchema), pagination })
  .openapi('ZoneList');

export const aisleSchema = z
  .object({
    ...storageBase,
    aisleCode: z.string(),
    // Null = hangs directly off the building.
    zoneId: z.string().uuid().nullable(),
    traversalSequence: z.number().int().nullable(),
  })
  .openapi('Aisle');

export const aisleListSchema = z
  .object({ aisles: z.array(aisleSchema), pagination })
  .openapi('AisleList');

export const rackSchema = z
  .object({
    ...storageBase,
    rackCode: z.string(),
    // At most one of these is set; both null means it hangs off the building.
    aisleId: z.string().uuid().nullable(),
    zoneId: z.string().uuid().nullable(),
    maxLoadKg: z.number().nullable(),
  })
  .openapi('Rack');

export const rackListSchema = z
  .object({ racks: z.array(rackSchema), pagination })
  .openapi('RackList');

export const shelfSchema = z
  .object({
    ...storageBase,
    shelfCode: z.string(),
    rackId: z.string().uuid().nullable(),
    aisleId: z.string().uuid().nullable(),
    zoneId: z.string().uuid().nullable(),
    levelNumber: z.number().int().nullable(),
    heightFromFloorMm: z.number().int().nullable(),
    maxLoadKg: z.number().nullable(),
  })
  .openapi('Shelf');

export const shelfListSchema = z
  .object({ shelves: z.array(shelfSchema), pagination })
  .openapi('ShelfList');

export const binSchema = z
  .object({
    ...storageBase,
    binCode: z.string(),
    shelfId: z.string().uuid().nullable(),
    rackId: z.string().uuid().nullable(),
    aisleId: z.string().uuid().nullable(),
    zoneId: z.string().uuid().nullable(),
    lengthMm: z.number().int().nullable(),
    widthMm: z.number().int().nullable(),
    heightMm: z.number().int().nullable(),
    allowsMixedItems: z.boolean(),
    // Created with the warehouse so it can receive before anyone has built shelving. Flagged so a
    // picker can tell a generated bin from one somebody laid out.
    isSystemDefault: z.boolean(),
    // A PUT-AWAY ROUTING HINT and never an eligibility input: a `quality_hold` bin does not make
    // its contents rejected — `quality_state` on the position decides that alone.
    purpose: z.enum(BIN_PURPOSES).nullable(),
  })
  .openapi('Bin');

export const binListSchema = z
  .object({ bins: z.array(binSchema), pagination })
  .openapi('BinList');
