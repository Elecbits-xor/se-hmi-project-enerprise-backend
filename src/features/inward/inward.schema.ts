import {
  INWARD_DISCREPANCY_CATEGORIES,
  INWARD_DISCREPANCY_STATUSES,
  INWARD_DOCUMENT_KINDS,
  INWARD_PACKAGE_CONDITIONS,
  INWARD_PHOTO_KINDS,
  INWARD_VEHICLE_TYPES,
  INWARD_KINDS,
  INWARD_SOURCES,
  INWARD_STATUSES,
  MATERIAL_KINDS,
  MATERIAL_TYPES,
  UNITS_OF_MEASURE,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/** Request and response schemas for receiving. */

// --- Requests ---------------------------------------------------------------

/**
 * One line of an expected receipt: a thing the org believes is coming, and how much of it.
 *
 * `expectedQty` is required and positive. The column is nullable because a line added at the
 * gate records what was FOUND rather than what was promised — but on this path there is no
 * gate yet, so a line with no expectation is a row that says nothing, and
 * `inward_lines_has_a_quantity` would reject it anyway.
 *
 * Identity is weak WHERE THE KIND IS UNKNOWN — `mpn` or `description`, either alone — mirroring
 * `inward_lines_has_identity`. A receipt must never be blocked because the thing on the dock
 * does not fit a taxonomy: an unlabelled bag has neither an MPN nor a catalog row, only a
 * person's words. `componentId` (the global catalog link) is a valid third answer the DB accepts
 * and this path does not take yet.
 *
 * Once the kind IS known the rule tightens, because then there is a right answer: a `component`
 * must carry an `mpn` (everything downstream keys on it) and a `pcb` must not. See
 * `checkLineIdentity`.
 *
 * WEAK, but not shapeless: `material_kind` decides which identity is meaningful, so the two
 * kinds are checked separately below. A bare PCB has no manufacturer part number — it is the
 * org's own board, identified by its part number and gerber revision, and the fab house that
 * etched it is a supplier rather than the part's manufacturer. An `mpn` on a `pcb` line is
 * therefore a component pasted into the wrong row, and accepting it would put a value in the
 * column every downstream MPN lookup keys on.
 *
 * NOTE the absent rule: nothing here rejects the same MPN twice. That is not an oversight —
 * `inward_lines` is uniquely keyed on `(inward_id, line_no)` and nothing else, precisely
 * because one part legitimately arrives as two lines (two lots, two POs, two prices).
 */
const lineIdentityShape = {
  mpn: z.string().trim().min(1).max(200).optional(),
  manufacturer: z.string().trim().max(200).optional(),
  description: z.string().trim().max(2000).optional(),
  cpn: z.string().trim().max(200).nullish(),
  msl: z.string().trim().max(100).nullish(),
  rohsStatus: z.string().trim().max(100).nullish(),
  orderItemId: z.string().uuid().optional(),
  materialKind: z.enum(MATERIAL_KINDS).optional(),
  unit: z.enum(UNITS_OF_MEASURE).optional(),
  remarks: z.string().trim().max(2000).optional(),
};

/**
 * The identity rules, shared by every writer of a line so the three endpoints cannot drift into
 * three different opinions about what identifies a board.
 *
 * `resolved` is what the line will look like AFTER the write, which is why the patch endpoint
 * passes the merged row rather than the fields it received: clearing a description on a `pcb`
 * line is only invalid in light of the kind already stored.
 */
const checkLineIdentity = (
  resolved: {
    mpn?: string | null;
    description?: string | null;
    materialKind?: string | null;
  },
  ctx: z.RefinementCtx,
): void => {
  if (resolved.materialKind === 'pcb') {
    if (resolved.mpn) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mpn'],
        message: 'A pcb line carries no mpn — describe the board instead',
      });
    }
    // Said explicitly rather than left to the generic rule below, because for a board it is the
    // ONLY identity available: with `mpn` refused and `componentId` not accepted here, a pcb
    // line without a description could not say what arrived at all.
    if (!resolved.description) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['description'],
        message: 'description is required for a pcb line',
      });
    }
    return;
  }

  /*
   * A COMPONENT is identified by its manufacturer part number, full stop.
   *
   * Stricter than the general rule below, and deliberately so: a component is a catalogued thing
   * with a maker's number printed on the reel, and everything downstream keys on it — the GRN
   * posts to stock by MPN, IQC samples by MPN, a recall is scoped by MPN and lot. A component
   * line carrying only "black caps, small" is a row that cannot be received into anything, so it
   * is refused here rather than accepted and stranded later.
   */
  if (resolved.materialKind === 'component' && !resolved.mpn) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['mpn'],
      message: 'mpn is required for a component line',
    });
    return;
  }

  /*
   * The fallback, for a line whose kind is not yet known. Still weak on purpose — see the header
   * comment: an unlabelled bag has neither an MPN nor a catalog row, only a person's words, and a
   * receipt must never be blocked because the thing on the dock does not fit a taxonomy.
   */
  if (!resolved.mpn && !resolved.description) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['mpn'],
      message: 'Either mpn or description is required',
    });
  }
};

const createInwardLineSchema = z
  .object({ ...lineIdentityShape, expectedQty: z.number().int().positive() })
  .strict()
  .superRefine(checkLineIdentity);

/**
 * A line added to a receipt that already exists — the gate finding something the paperwork did
 * not list, or purchase adding a line they missed.
 *
 * Unlike the create-time schema, `expectedQty` is OPTIONAL and `receivedQty` is accepted, with at
 * least one required. That asymmetry is the point: a bag of heatsinks nobody ordered has no
 * expectation to record, only a count, and `inward_lines_has_a_quantity` asks for either.
 *
 * `receivedQty` allows zero, where `expectedQty` must be positive: an expectation of nothing is
 * not an expectation, but a count of zero is a short delivery and has to be recordable.
 *
 * Against an expectation, zero is the ONLY count accepted. Any other number for an expected line
 * comes from its GRN cartons: a typed count of 300 against 300 made the line look received, hid
 * its Create GRN, and nothing ever reached IQC or stock.
 */
export const addInwardLineSchema = z
  .object({
    ...lineIdentityShape,
    expectedQty: z.number().int().positive().optional(),
    receivedQty: z.number().int().min(0).optional(),
  })
  .strict()
  .superRefine((line, ctx) => {
    checkLineIdentity(line, ctx);
    if (line.expectedQty === undefined && line.receivedQty === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expectedQty'],
        message: 'Either expectedQty or receivedQty is required',
      });
    }
    if (
      line.expectedQty !== undefined &&
      line.receivedQty !== undefined &&
      line.receivedQty > 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['receivedQty'],
        message:
          'An expected line is counted through its GRN cartons; only 0 (an empty carton) can be entered here',
      });
    }
  });

export type AddInwardLineInput = z.infer<typeof addInwardLineSchema>;

/**
 * Editing one line. Every field is optional, but the body may not be empty.
 *
 * `nullish` on the identity and descriptive fields so a value can be CLEARED, which `optional`
 * alone cannot express — omitting a key and sending null mean different things here, and a screen
 * that lets someone delete a wrong manufacturer needs the second.
 *
 * The identity rules are not re-checked here: they depend on the stored row, so the service
 * merges the patch onto it and validates the result (see `updateLine`). Doing it in Zod would
 * pass a `pcb` line with a cleared description whenever `materialKind` was not in the body.
 */
export const updateInwardLineSchema = z
  .object({
    mpn: z.string().trim().min(1).max(200).nullish(),
    manufacturer: z.string().trim().max(200).nullish(),
    description: z.string().trim().max(2000).nullish(),
    cpn: z.string().trim().max(200).nullish(),
    msl: z.string().trim().max(100).nullish(),
    rohsStatus: z.string().trim().max(100).nullish(),
    materialKind: z.enum(MATERIAL_KINDS).nullish(),
    unit: z.enum(UNITS_OF_MEASURE).nullish(),
    expectedQty: z.number().int().positive().nullish(),
    // No `receivedQty`: once a line exists its count is the sum of its GRN cartons, written by the
    // GRN, so a typed number could only disagree with the cartons until the next one overwrote it.
    remarks: z.string().trim().max(2000).nullish(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  });

export type UpdateInwardLineInput = z.infer<typeof updateInwardLineSchema>;

/**
 * Gate entry: the truck is physically here.
 *
 * Almost every field is optional because the gate records what it can SEE, and a receipt whose
 * vehicle nobody noted is still a receipt. What is NOT optional is the effect: this is the only
 * writer of `expected -> in_progress`, so calling it is the statement that material has arrived
 * and is sitting in quarantine.
 *
 * NO FILE IS REQUIRED, and none is accepted. The gate scans each paper's barcode and ticks what
 * it checked; the invoice and challan go back out with the driver. Requiring a scan taught the
 * gate to upload something — anything — to clear the field, which is a worse record than an
 * honest assertion. `vehicleNumber` used to sit here too and no longer does — a hand-carried
 * longer does — a hand-carried delivery or a courier drop has no vehicle to note, and refusing
 * those pushed the gate into typing "NA".
 *
 * `purchaseOrderVerified` carries no file. Our PO is already on the platform, so the gate's job
 * against it is comparison rather than collection — see `inward_documents`.
 *
 * `arrivedAt` defaults to now in the service rather than here, so the timestamp is the server's
 * and not a client clock that may be minutes out.
 */
export const gateEntrySchema = z
  .object({
    arrivedAt: z.string().datetime().optional(),
    // Optional, and uppercased when present so two people typing the same plate two ways do not
    // produce two vehicles in the gate log.
    vehicleNumber: z
      .string()
      .trim()
      .max(100)
      .transform((v) => v.toUpperCase())
      .optional(),
    // Recorded off the challan in the driver's hand. Optional because a delivery note is not
    // universal, and a receipt is not worth refusing over a number the supplier did not print.
    challanNumber: z.string().trim().min(1).max(100).optional(),
    // Zero is legal: a truck arriving with the paperwork and none of the goods is a discrepancy
    // worth recording, not a write worth refusing. Mirrors `inwards_carton_counts_non_negative`.
    receivedCartonCount: z.number().int().min(0).optional(),
    // The building the truck is at. Every receipt from this inward posts into its receiving bin.
    warehouseId: z.string().uuid().optional(),

    /*
     * --- The three papers, as ASSERTIONS rather than files. ---
     *
     * NOTHING IS UPLOADED HERE. The gate scans the barcode on the invoice, the challan and the PO
     * and ticks what it checked; the paper itself leaves with the driver. Taking a file taught the
     * gate to upload something — anything — to clear a required field, which is a worse record
     * than an honest assertion with no scan behind it.
     *
     * Defaulting these to true would make the assertion automatic and therefore worthless.
     */
    invoiceVerified: z.boolean().default(false),
    deliveryChallanVerified: z.boolean().default(false),
    purchaseOrderVerified: z.boolean().default(false),

    documentMatched: z.boolean().default(true),
    documentMismatchReason: z.string().trim().max(2000).optional(),
    remarks: z.string().trim().max(2000).optional(),

    // --- Who and what brought it. All optional: a courier drop has no driver. ---
    vehicleType: z.enum(INWARD_VEHICLE_TYPES).optional(),
    driverName: z.string().trim().min(1).max(120).optional(),
    // Digits with the separators people actually type (+91 98450-12345); length bounds keep a
    // stray note out of the field.
    driverPhone: z
      .string()
      .trim()
      .regex(/^\+?[0-9][0-9 -]{5,18}[0-9]$/, 'Enter a phone number')
      .optional(),
    // Anything but `good` also raises a `damage` discrepancy (once, not on every re-save).
    packageCondition: z.enum(INWARD_PACKAGE_CONDITIONS).optional(),
    /*
     * The gate's photos, as files already uploaded through `inward-photo`. When present this is
     * the FULL set, like the papers: a photo missing from a re-save is one the gate removed.
     * Absent leaves the stored photos untouched.
     */
    photos: z
      .array(
        z.object({
          documentId: z.string().uuid(),
          kind: z.enum(INWARD_PHOTO_KINDS),
        }),
      )
      .max(20)
      .optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (
      val.documentMatched === false &&
      (!val.documentMismatchReason || !val.documentMismatchReason.trim())
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['documentMismatchReason'],
        message: 'Reason is required when documents do not match',
      });
    }
  });

export type GateEntryInput = z.infer<typeof gateEntrySchema>;

/**
 * Request body for recording a discrepancy on an inward receipt (Gate or Store).
 */
export const createInwardDiscrepancySchema = z
  .object({
    inwardLineId: z.string().uuid().optional(),
    category: z.enum(INWARD_DISCREPANCY_CATEGORIES),
    affectedQty: z.number().int().positive().optional(),
    remarks: z.string().trim().max(2000).optional(),
    immediateActionTaken: z.string().trim().max(2000).optional(),
  })
  .strict();

export type CreateInwardDiscrepancyInput = z.infer<typeof createInwardDiscrepancySchema>;

/**
 * Request body for updating a discrepancy (e.g. resolving it).
 */
export const updateInwardDiscrepancySchema = z
  .object({
    status: z.enum(INWARD_DISCREPANCY_STATUSES).optional(),
    remarks: z.string().trim().max(2000).optional(),
    disposition: z.string().trim().max(2000).optional(),
    resolutionRemarks: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided to update',
  });

export type UpdateInwardDiscrepancyInput = z.infer<typeof updateInwardDiscrepancySchema>;

/**
 * Create a receipt by hand, for a delivery that has not arrived yet.
 *
 * The sender is a plain NAME. `inwards_has_sender` is satisfied by either column, so the typed
 * name alone is a valid answer for a supplier whether or not they are on the platform — and it
 * is the only one a person at a keyboard gets to give. `vendorOrgId` is deliberately NOT here:
 * it is a foreign key to another org, so letting the body choose it independently of the order
 * would admit a receipt whose PO names one supplier and whose vendor column names another, with
 * nothing downstream able to say which is true. The server derives it from the resolved order
 * instead (see `create`).
 *
 * `orderId` IS accepted — it is how "ordered 5,000, received 4,800 across two deliveries" stays
 * answerable for a supplier who dispatches offline. Being a foreign reference, it is not trusted:
 * the service resolves it against the CALLER'S org before writing anything, and an order
 * belonging to anyone else answers 404.
 *
 * What this body CANNOT set is as much of the design as what it can:
 *
 *  - `source` is always written `manual` — this endpoint IS the manual path, so accepting the
 *    discriminator would let a caller label their own row as system-created and quietly
 *    corrupt the unplanned-receipt report.
 *  - `status` is always `expected`. The gate moves it on; a receipt that could be born
 *    `verified` would skip the count it exists to record.
 *  - `kind` is always `purchase`. The other member, `free_issue`, is the customer's own
 *    material and `inwards_free_issue_has_project` requires a project link to prove it — so
 *    with no `projectId` accepted here, offering the value would only produce a receipt the
 *    database refuses.
 *  - `inwardNumber` is allocated by the server from the org's gap-free counter.
 *  - `shipmentId` and `projectId` are the dispatch path's to set. `orderId` is taken here,
 *    but authorized rather than trusted; `vendorOrgId` is derived from it, never sent.
 *  - `arrivedAt` / `vehicleNumber` / `receivedCartonCount` are the gate's fields, recorded
 *    when the truck is physically there rather than guessed in advance.
 */
export const createInwardSchema = z
  .object({
    // Required, because it is now the only thing naming the sender — the one fact
    // `inwards_has_sender` insists a receipt cannot be without.
    vendorName: z.string().trim().min(1).max(200),
    orderId: z.string().uuid().optional(),
    poNumber: z.string().trim().min(1).max(100),
    challanNumber: z.string().trim().min(1).max(100).optional(),
    challanDate: z.string().datetime().optional(),
    expectedDeliveryAt: z.string().datetime().optional(),
    expectedCartonCount: z.number().int().min(0).optional(),
    remarks: z.string().trim().max(2000).optional(),

    /**
     * What is expected in the delivery, written in the same transaction as the receipt.
     *
     * In the call rather than added one at a time because the person typing this has the
     * purchase order in front of them with every line on it, and N separate requests means a
     * half-built receipt when the fourth one fails. Same reasoning as `POST /items` taking its
     * `packagings[]`.
     *
     * OPTIONAL, though — a receipt raised only to say "a delivery is coming from X on Friday"
     * is a legitimate row, and the gate can add the lines when the cartons are open. Lines
     * found at the gate that nobody expected are appended at MAX(line_no) + 1 by a later
     * endpoint, which is why this array is not the only way rows get here.
     */
    lines: z.array(createInwardLineSchema).optional(),
  })
  .strict();

export type CreateInwardInput = z.infer<typeof createInwardSchema>;

/**
 * A date boundary for a range filter.
 *
 * Accepts a plain date (`2026-09-22`) as well as a full timestamp, because the callers are
 * date pickers and requiring a time would make the common case awkward. Kept as a validated
 * STRING rather than coerced to a Date here: a date-only bound means the whole day, and
 * whether that resolves to the start or the end of it depends on which end of the range it
 * is. The service applies that rule, where both ends are visible at once.
 */
const dateBoundary = z
  .string()
  .trim()
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: 'Must be a date (2026-09-22) or an ISO timestamp',
  });

/**
 * The receipts list: filters, sort and one page.
 *
 * `limit` is the page size, capped so a client cannot ask for the whole table in one request.
 * Offset paging rather than cursors, matching the inventory list: these pages are read by a
 * human scanning a dashboard, not walked end to end by a job.
 */
export const listInwardsQuerySchema = z
  .object({
    // Matches the receipt number or the vendor name, which are the two things a person at the
    // gate has in front of them on paper.
    q: z.string().trim().min(1).max(200).optional(),

    status: z.enum(INWARD_STATUSES).optional(),
    source: z.enum(INWARD_SOURCES).optional(),
    kind: z.enum(INWARD_KINDS).optional(),

    // Two independent ranges, because they answer different questions: "what is due this
    // week" reads the expected date, "what did we book yesterday" reads the created date.
    expectedFrom: dateBoundary.optional(),
    expectedTo: dateBoundary.optional(),
    createdFrom: dateBoundary.optional(),
    createdTo: dateBoundary.optional(),

    // `expectedDeliveryAt` is nullable, so sorting by it puts receipts with no date last in
    // either direction rather than letting NULLs float to the top of a descending list.
    sortBy: z
      .enum(['createdAt', 'expectedDeliveryAt', 'inwardNumber'])
      .default('createdAt'),
    sort: z.enum(['asc', 'desc']).default('desc'),

    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict()
  .superRefine((query, ctx) => {
    // An inverted range returns nothing and looks like "there is no data" rather than "the
    // filter is backwards", so it is refused rather than silently answered.
    const inverted = (from?: string, to?: string) =>
      from && to && Date.parse(from) > Date.parse(to);

    if (inverted(query.expectedFrom, query.expectedTo)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expectedTo'],
        message: 'expectedTo must not be before expectedFrom',
      });
    }
    if (inverted(query.createdFrom, query.createdTo)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['createdTo'],
        message: 'createdTo must not be before createdFrom',
      });
    }
  });

export type ListInwardsQuery = z.infer<typeof listInwardsQuerySchema>;

// --- Responses --------------------------------------------------------------

export const inwardLineSchema = z
  .object({
    id: z.string().uuid(),
    // The line's number within its receipt — server-assigned, and what a person counting
    // cartons reads off the sheet. Stable, so a client can render "line 3" and mean it.
    lineNo: z.number().int(),
    // The catalog link, null until a path that resolves one exists. Kept in the shape so a
    // client can already tell a catalogued part from a hand-typed one.
    componentId: z.string().uuid().nullable(),
    orderId: z.string().uuid().nullable().optional(),
    orderItemId: z.string().uuid().nullable().optional(),
    shipmentId: z.string().uuid().nullable().optional(),
    shipmentItemId: z.string().uuid().nullable().optional(),
    mpn: z.string().nullable(),
    manufacturer: z.string().nullable(),
    description: z.string().nullable(),
    cpn: z.string().nullable().optional(),
    // The label as the VENDOR declared it at dispatch, carried onto the receipt. What the gate
    // reads off the reel itself is the GRN's own record, so the two can be compared.
    lotNumber: z.string().nullable().optional(),
    manufacturerLotCode: z.string().nullable().optional(),
    dateCode: z.string().nullable().optional(),
    msl: z.string().nullable().optional(),
    rohsStatus: z.string().nullable().optional(),
    materialCode: z.string().nullable().optional(),
    materialKind: z.enum(MATERIAL_KINDS).nullable(),
    // What to SHOW the line as: `materialKind`, or Mechanical / Other when the receipt's sourcing
    // project has that BOM type. Read-only and derived; `materialKind` is what IQC uses.
    materialType: z.enum(MATERIAL_TYPES).nullable(),
    // The category the line is, or will be, filed under at IQC: the item's own when the org
    // already holds it, else what it was ordered as (a fab order is PCB, a sourcing line its
    // category), else its catalogue part's mapping. Null when nothing says.
    category: z.object({ code: z.string(), name: z.string() }).nullable(),
    unit: z.enum(UNITS_OF_MEASURE).nullable(),
    // What was promised, and what was found. `receivedQty` is null until the gate counts —
    // which is different from a counted zero, and the difference is the whole point of the
    // nullable: zero means "the paperwork said 100 and the box was empty".
    expectedQty: z.number().int().nullable(),
    receivedQty: z.number().int().nullable(),
    remarks: z.string().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('InwardLine');

export const inwardDiscrepancySchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    inwardId: z.string().uuid(),
    inwardLineId: z.string().uuid().nullable(),
    discrepancyNumber: z.string(),
    category: z.enum(INWARD_DISCREPANCY_CATEGORIES),
    status: z.enum(INWARD_DISCREPANCY_STATUSES),
    affectedQty: z.number().int().nullable(),
    remarks: z.string().nullable(),
    immediateActionTaken: z.string().nullable().optional(),
    disposition: z.string().nullable().optional(),
    resolutionRemarks: z.string().nullable().optional(),
    resolvedAt: z.string().datetime().nullable(),
    resolvedByMembershipId: z.string().uuid().nullable(),
    createdByMembershipId: z.string().uuid().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('InwardDiscrepancy');

/**
 * One of the three papers a delivery was checked against.
 *
 * Carries the file's `filename` and `location` alongside the id so the receipt screen can show a
 * "view" link without a second round trip per document — the whole point of the join in
 * `findDocuments`. Both are null for `purchase_order`, which has no file by construction.
 */
export const inwardDocumentSchema = z
  .object({
    id: z.string().uuid(),
    kind: z.enum(INWARD_DOCUMENT_KINDS),
    documentId: z.string().uuid().nullable(),
    filename: z.string().nullable(),
    // The S3 URL the client opens. Null for the PO, and for a file whose row has since gone.
    location: z.string().nullable(),
    // Null until somebody asserted the paper is right; the pair is never half-set.
    verifiedAt: z.string().datetime().nullable(),
    verifiedByMembershipId: z.string().uuid().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('InwardDocument');

export const inwardPhotoSchema = z
  .object({
    id: z.string().uuid(),
    kind: z.enum(INWARD_PHOTO_KINDS),
    documentId: z.string().uuid(),
    filename: z.string().nullable(),
    // The S3 URL the client opens. Null only for a file whose row has since gone.
    location: z.string().nullable(),
    createdAt: z.string().datetime(),
  })
  .openapi('InwardPhoto');

export const inwardSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    inwardNumber: z.string(),
    // The consignment's own number, copied at dispatch. Null on a receipt raised by hand.
    shipmentNumber: z.string().nullable(),
    status: z.enum(INWARD_STATUSES),
    // Echoed back rather than left implicit: a client that lists receipts renders the
    // planned and unplanned ones differently, and this is the column that tells them apart.
    source: z.enum(INWARD_SOURCES),
    kind: z.enum(INWARD_KINDS),
    // The sender, either way it was recorded: an org id when the dispatch path linked one, a
    // typed name on the manual path. Both nullable individually, never both null.
    vendorOrgId: z.string().uuid().nullable(),
    vendorName: z.string().nullable(),
    // Reference fields
    poNumber: z.string().nullable(),
    challanNumber: z.string().nullable(),
    challanDate: z.string().datetime().nullable(),
    // The building the gate booked the truck into; null until somebody names one.
    warehouseId: z.string().uuid().nullable(),
    vehicleNumber: z.string().nullable(),
    vehicleType: z.enum(INWARD_VEHICLE_TYPES).nullable(),
    driverName: z.string().nullable(),
    driverPhone: z.string().nullable(),
    packageCondition: z.enum(INWARD_PACKAGE_CONDITIONS).nullable(),
    arrivedAt: z.string().datetime().nullable(),
    documentMatched: z.boolean().nullable().optional(),
    receivedCartonCount: z.number().int().nullable(),
    // The three links a manual receipt never has. Present in the shape anyway because the
    // dispatch path fills them, and a response whose keys changed per path would make every
    // client branch on how the row happened to be created.
    shipmentId: z.string().uuid().nullable(),
    orderId: z.string().uuid().nullable(),
    projectId: z.string().uuid().nullable(),
    expectedDeliveryAt: z.string().datetime().nullable(),
    expectedCartonCount: z.number().int().nullable(),
    remarks: z.string().nullable(),
    // The author, or null for a system-created receipt — `inwards_dispatch_has_no_author`
    // is what makes that null mean "the trigger did this" rather than "we forgot".
    createdByMembershipId: z.string().uuid().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    // In line order. Empty when the receipt was raised without them, never absent — a client
    // rendering a table should not have to distinguish "no lines" from "lines not loaded".
    lines: z.array(inwardLineSchema),
    // Discrepancy notes raised against this receipt (or its lines).
    discrepancies: z.array(inwardDiscrepancySchema),
    // The gate paperwork: at most one row per kind, and absent kinds simply have no row — a
    // receipt that never reached the gate carries an empty array rather than three empty slots.
    documents: z.array(inwardDocumentSchema),
    // The gate's photos, oldest first. Empty when none were taken, never absent.
    photos: z.array(inwardPhotoSchema),
  })
  .openapi('Inward');

export const createInwardFromOrderSchema = z
  .object({
    challanNumber: z.string().trim().max(100).optional().nullable(),
    challanDate: z.string().datetime({ offset: true }).optional().nullable(),
    expectedDeliveryAt: z.string().datetime({ offset: true }).optional().nullable(),
    expectedCartonCount: z.number().int().positive().optional().nullable(),
    remarks: z.string().trim().max(2000).optional().nullable(),
  })
  .optional();

export type CreateInwardFromOrderInput = z.infer<typeof createInwardFromOrderSchema>;

/**
 * One row of the receipts list.
 *
 * Carries `lineCount` and `expectedQtyTotal` instead of the lines themselves, both computed in
 * SQL: a list of twenty receipts should not fetch every line of every one of them to render a
 * count, and the full lines are one request away on the detail route.
 */
export const inwardSummarySchema = z
  .object({
    id: z.string().uuid(),
    inwardNumber: z.string(),
    // The consignment's own number, copied at dispatch. Null on a receipt raised by hand.
    shipmentNumber: z.string().nullable(),
    status: z.enum(INWARD_STATUSES),
    source: z.enum(INWARD_SOURCES),
    kind: z.enum(INWARD_KINDS),
    vendorOrgId: z.string().uuid().nullable(),
    vendorName: z.string().nullable(),
    poNumber: z.string().nullable(),
    orderId: z.string().uuid().nullable().optional(),
    shipmentId: z.string().uuid().nullable().optional(),
    challanNumber: z.string().nullable(),
    challanDate: z.string().datetime().nullable(),
    expectedDeliveryAt: z.string().datetime().nullable(),
    expectedCartonCount: z.number().int().nullable(),
    documentMatched: z.boolean().nullable().optional(),
    lineCount: z.number().int(),
    expectedQtyTotal: z.number().int(),
    discrepancyCount: z.number().int(),
    hasOpenDiscrepancies: z.boolean(),
    createdAt: z.string().datetime(),
  })
  .openapi('InwardSummary');

export const inwardListSchema = z
  .object({
    inwards: z.array(inwardSummarySchema),
    // `total` is the count matching the FILTERS, not the org's whole table, so a client can
    // render "showing 20 of 143" for the current query rather than an unrelated number.
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('InwardList');
