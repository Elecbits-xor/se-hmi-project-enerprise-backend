import { CONTAINER_STATUSES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Request and response schemas for containers — the movable carriers material sits in: trays,
 * reels, tubes, magazines, totes, boxes, pallets.
 *
 * Its own feature rather than part of `facilities` (which owns plants, warehouses and the
 * zone → aisle → rack → shelf → bin grid) for the reason the table is its own file: everything
 * in that grid is WHERE something is and cannot move, while a carrier moves and carries its
 * identity with it. A tray is in a bin the way a part is in a tray.
 *
 * Three rules shape every schema below:
 *
 * 1. **No code is accepted.** `containerCode` is allocated from the org's own counter (CNT-001)
 *    inside the inserting transaction, so there is no field to supply one in and none to edit it
 *    with afterwards — it is the value printed on the carrier and scanned off it.
 * 2. **`containerTypeId` names a row in `packagings`**, not one of a fixed list of kinds. Which
 *    kinds exist is data that platform-wide master owns, so nothing here enumerates them: the
 *    request carries an id, the service refuses an unknown or retired one, and the response joins
 *    the form's code, name and symbol so a client never has to fetch the list to render a row.
 * 3. **There is no contents field of any kind.** What is inside a carrier is a property of the
 *    stock, not of the carrier, so a body naming `contents`, `items`, `quantity` or a material is
 *    rejected outright rather than silently ignored — which is what `.strict()` buys over a plain
 *    object, whose default is to strip an unknown key and report success.
 */

const nameField = z.string().trim().min(1).max(200);

/** Bounded at the same 2000 characters every other `note` in this API uses. */
const noteSchema = z.string().trim().max(2000);

/**
 * A capacity, matching the column's `numeric(14, 3)`. Three decimals because a capacity is
 * legitimately fractional in a weight or a length unit (2.5 kg of loose hardware in a tote), and
 * `multipleOf` is what makes the rejection honest: Postgres would round a fourth decimal
 * silently, so it is refused at the boundary instead of quietly altered on the way in.
 *
 * Strictly positive — a zero-capacity carrier is not a very small tray, it is a typo.
 */
const capacityField = z.number().positive().max(99_999_999_999.999).multipleOf(0.001);

const statusField = z.enum(CONTAINER_STATUSES);

/** Every update must change something; an empty body is a 400 rather than a silent no-op. */
const notEmpty = { message: 'At least one field must be provided' } as const;

const CAPACITY_PAIR = 'A capacity needs both a quantity and a unit, or neither';

/**
 * Create a container. Only the type is required: a carrier is registered the moment it is
 * labelled, which is usually before anyone has measured what it holds or decided where it lives.
 *
 * `currentBinId` is optional because null is a real state and not a gap — a carrier in transit
 * between sites, out on the line, or not yet put away after arriving. When given it must be an
 * active bin in the caller's org.
 *
 * A container created here is EMPTY. There is no way to say otherwise, which is the point.
 */
export const createContainerSchema = z
  .object({
    // A uuid here and a live `packagings` row in the service: which forms exist is that master's
    // business, so the boundary checks the shape and the service checks the row.
    containerTypeId: z.string().uuid(),
    // Optional, unlike every level of the storage grid where a name is required: a zone is called
    // "Raw Store" because people navigate by the name, while nobody names the four hundredth
    // identical tray. The code on the carrier is its identity.
    name: nameField.optional(),
    currentBinId: z.string().uuid().optional(),
    capacityQuantity: capacityField.optional(),
    capacityUomId: z.string().uuid().optional(),
    // Whether the carrier ITSELF is ESD-safe — a conductive tray or a shielded bag, as opposed to
    // plain cardboard. A static-sensitive part is only protected when the area and the thing it
    // sits in both are, which is why this is here as well as on the zone.
    isEsdProtected: z.boolean().optional(),
    // Defaults to false in the column, as it does for a bin: a single-part carrier is what keeps a
    // count meaningful, so mixing is a decision taken for bulk consumables rather than assumed.
    allowsMixedItems: z.boolean().optional(),
    note: noteSchema.optional(),
  })
  .strict()
  // A capacity without a unit is not a number, and a unit without a quantity states nothing.
  // Caught here so the response names the fields instead of surfacing the DB's check constraint.
  .refine((body) => (body.capacityQuantity == null) === (body.capacityUomId == null), {
    message: CAPACITY_PAIR,
  });

/**
 * Edit a container. `null` clears an optional field — a name nobody uses, a capacity nobody
 * trusts, a `currentBinId` for a carrier that has left the building.
 *
 * `containerTypeId` is editable, which it will not be forever: today nothing points at a
 * container, so a mis-entered type is simply a correction. Once stock names a carrier, changing
 * what kind of thing it is rewrites the meaning of every quantity recorded inside it, and the
 * refusal belongs with the code that posts those quantities.
 *
 * The same applies to `currentBinId`: moving an EMPTY carrier is this edit, while moving an
 * occupied one also moves what is inside it and will have to be posted as a movement rather than
 * patched here.
 */
export const updateContainerSchema = z
  .object({
    containerTypeId: z.string().uuid().optional(),
    name: nameField.nullish(),
    currentBinId: z.string().uuid().nullish(),
    capacityQuantity: capacityField.nullish(),
    capacityUomId: z.string().uuid().nullish(),
    isEsdProtected: z.boolean().optional(),
    allowsMixedItems: z.boolean().optional(),
    note: noteSchema.nullish(),
    status: statusField.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, notEmpty)
  // Only a body that mentions BOTH halves can be judged here. Sending one alone is legitimate —
  // correcting a quantity against the unit already stored — and a pair that ends up half-set is
  // caught by the database, which is the only place that sees the stored half.
  .refine(
    (body) =>
      !('capacityQuantity' in body && 'capacityUomId' in body) ||
      (body.capacityQuantity == null) === (body.capacityUomId == null),
    { message: CAPACITY_PAIR },
  );

/** Values arrive as strings, so numbers are coerced. */
export const listContainersQuerySchema = z.object({
  search: z.string().trim().optional(),
  status: statusField.optional(),
  containerTypeId: z.string().uuid().optional(),
  // "What is parked in this bin", which is what a bin's detail view asks.
  currentBinId: z.string().uuid().optional(),
  // "Which carriers are in this building", resolved through the bin each one sits in. A container
  // has no `warehouseId` of its own precisely because it moves between them.
  warehouseId: z.string().uuid().optional(),
  // Carriers with no location at all — in transit, on the line, or arrived and not yet put away.
  // Deliberately separate from `currentBinId`: a client cannot ask for "null" through a uuid
  // filter, and this is the question a putaway worklist is built on.
  unassigned: z.enum(['true', 'false']).optional(),
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreateContainerInput = z.infer<typeof createContainerSchema>;
export type UpdateContainerInput = z.infer<typeof updateContainerSchema>;
export type ListContainersQuery = z.infer<typeof listContainersQuerySchema>;

// --- Responses --------------------------------------------------------------

/**
 * The membership that created the row, with its name resolved server-side so a list does not
 * fetch a member per row. Null where the membership has been removed; the name is separately
 * nullable, since a membership can outlive the user having set a full name.
 */
const membershipRefSchema = z
  .object({ id: z.string().uuid(), name: z.string().nullable() })
  .nullable();

/**
 * Where the carrier is, joined rather than left as an id: a list of trays is unreadable without
 * the bin code beside each one, and a request per row is what the join exists to avoid.
 * `warehouseId` comes along because it is the building the carrier is currently in — a fact the
 * container row itself cannot hold, since it moves.
 */
const binRefSchema = z
  .object({
    id: z.string().uuid(),
    binCode: z.string(),
    name: z.string(),
    warehouseId: z.string().uuid(),
  })
  .nullable();

/** The capacity's unit, joined for the same reason: "1000" is not a capacity, "1000 pcs" is. */
const uomRefSchema = z
  .object({ id: z.string().uuid(), code: z.string(), symbol: z.string() })
  .nullable();

/**
 * WHAT the carrier is, joined from `packagings`. NOT nullable, unlike the two refs above: a
 * container's type is required and behind a foreign key, so this object always resolves.
 *
 * `name` is the label a picker shows ('Reel', 'Anti-static Bag') and `symbol` the word that prints
 * in running text ("on 2 reels"). Both come along because the alternative is every client holding
 * its own copy of the packaging list to turn an id into a word.
 */
const packagingRefSchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
  symbol: z.string(),
});

const pagination = z.object({
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});

export const containerSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    containerCode: z.string(),
    // The id is kept beside the joined object because the id is what a PATCH sends back.
    containerTypeId: z.string().uuid(),
    containerType: packagingRefSchema,
    name: z.string().nullable(),
    currentBinId: z.string().uuid().nullable(),
    currentBin: binRefSchema,
    // A number, not the string the driver hands back for `numeric` — a client compares a capacity
    // against a count, and a string would compare lexically ("9" > "10").
    capacityQuantity: z.number().nullable(),
    capacityUomId: z.string().uuid().nullable(),
    capacityUom: uomRefSchema,
    isEsdProtected: z.boolean(),
    allowsMixedItems: z.boolean(),
    note: z.string().nullable(),
    status: statusField,
    createdByMembership: membershipRefSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('Container');

export const containerListSchema = z
  .object({ containers: z.array(containerSchema), pagination })
  .openapi('ContainerList');
