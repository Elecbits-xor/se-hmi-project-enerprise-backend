import {
  COMPONENT_PACKAGING_TYPES,
  GRN_STATUSES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/** Request and response schemas for goods receiving notes. */

// --- Requests ---------------------------------------------------------------

/**
 * One PHYSICAL PACKAGE being labelled: this reel, this bag, this stack of panels.
 *
 * The grain is the whole point of the table. One receipt line of 500 pieces that arrived as two
 * reels of 250 is TWO of these, because a printed label has to name exactly one package and the
 * two reels can carry different lots and be inspected separately.
 *
 * The package carries no MPN, manufacturer or unit: those are read upstream through
 * `inwardLineId`, so they cannot drift from what the gate recorded.
 */
const createGrnLineSchema = z
  .object({
    inwardLineId: z.string().uuid(),
    // Read off THIS package's label. Unvalidated text — a supplier's lot format is the
    // supplier's business, and a pattern check would block receiving over a label nobody can
    // change. Optional because not every package carries one.
    lotNumber: z.string().trim().min(1).max(200).optional(),
    // The physical form this package arrived in (cut tape, reel, tray…).
    // Optional — defaults to 'bulk' when posted to inventory.
    packaging: z.enum(COMPONENT_PACKAGING_TYPES).optional(),
    // Strictly positive: a GRN line exists because a package is in somebody's hands, so unlike a
    // receipt line there is no "zero arrived" case to record. A package of nothing is not a
    // package.
    receivedQty: z.number().int().positive(),
    // Shelf life fields
    shelfLifeApplicable: z.boolean().optional(),
    shelfLifeDuration: z.number().int().positive().nullish(),
    shelfLifeUnit: z.string().trim().max(50).nullish(),
    manufacturingDate: z.string().datetime().nullish(),
    expiryDate: z.string().datetime().nullish(),
  })
  .strict();

/**
 * Cut a GRN from a receipt.
 *
 * `lines` is required and non-empty: a GRN with no packages is a number spent on nothing, and the
 * document exists to say what was physically labelled.
 *
 * The receipt comes from the PATH, not the body. One authoritative source: a body field could
 * disagree with the URL, and then either the route is lying or the payload is.
 *
 * What the body cannot set: `grnNumber` (allocated from the org's counter), `status` (always
 * `draft`, since no label has been printed yet), `orgId` (from the caller's membership), and the
 * accepted/rejected split on each line, which is the verdict and not known at labelling time.
 */
export const createGrnSchema = z
  .object({
    remarks: z.string().trim().max(2000).optional(),
    lines: z.array(createGrnLineSchema).min(1).max(500),
  })
  .strict();

export type CreateGrnInput = z.infer<typeof createGrnSchema>;

/** Issuing a GRN. No body fields today; the transition is the whole request. */
export const issueGrnSchema = z.object({}).strict();

/**
 * Editing one carton of a DRAFT document.
 *
 * All four fields are what a person learns by physically opening the carton: the lot printed inside,
 * the real count, and how much of it is usable. Every one is optional and at least one is required.
 *
 * `receivedQty` is here because the count written at receipt is a reading off a label, and opening
 * the carton is what establishes the truth — which may be more or less. Changing it recomputes the
 * receipt line's total, so the two can never disagree.
 *
 * `acceptedQty`/`rejectedQty` are `nullish` so a verdict can be UNDONE by sending null, which is
 * different from a judged zero: `acceptedQty: 0` condemns the whole carton, `null` means nobody has
 * looked yet. Their sum may not exceed what the carton holds.
 *
 * Draft only. Once issued the labels are out and the stock has moved, so a correction is a
 * cancellation and a new document, never an edit.
 */
export const updateGrnLineSchema = z
  .object({
    lotNumber: z.string().trim().min(1).max(200).nullish(),
    packaging: z.enum(COMPONENT_PACKAGING_TYPES).nullish(),
    receivedQty: z.number().int().positive().optional(),
    acceptedQty: z.number().int().min(0).nullish(),
    rejectedQty: z.number().int().min(0).nullish(),
    shelfLifeApplicable: z.boolean().nullish(),
    shelfLifeDuration: z.number().int().positive().nullish(),
    shelfLifeUnit: z.string().trim().max(50).nullish(),
    manufacturingDate: z.string().datetime().nullish(),
    expiryDate: z.string().datetime().nullish(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  });

export type UpdateGrnLineInput = z.infer<typeof updateGrnLineSchema>;

/** Adding a carton to a draft — a third reel nobody expected, found when the box came apart. */
export const addGrnLineSchema = z
  .object({
    inwardLineId: z.string().uuid(),
    lotNumber: z.string().trim().min(1).max(200).optional(),
    packaging: z.enum(COMPONENT_PACKAGING_TYPES).optional(),
    receivedQty: z.number().int().positive(),
    shelfLifeApplicable: z.boolean().optional(),
    shelfLifeDuration: z.number().int().positive().nullish(),
    shelfLifeUnit: z.string().trim().max(50).nullish(),
    manufacturingDate: z.string().datetime().nullish(),
    expiryDate: z.string().datetime().nullish(),
  })
  .strict();

export type AddGrnLineInput = z.infer<typeof addGrnLineSchema>;

/**
 * Voiding a document.
 *
 * The reason is REQUIRED, not optional. A cancellation reverses stock and frees the receipt for a
 * new document; without a reason the record says something was undone and nothing about why, which
 * is the one question anyone asks of it later.
 */
export const cancelGrnSchema = z
  .object({ reason: z.string().trim().min(1).max(2000) })
  .strict();

export type CancelGrnInput = z.infer<typeof cancelGrnSchema>;

const dateBoundary = z
  .string()
  .trim()
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: 'Must be a date (2026-09-22) or an ISO timestamp',
  });

export const listGrnsQuerySchema = z
  .object({
    // Matches the GRN number, which is what is written on the paperwork and the labels.
    q: z.string().trim().min(1).max(200).optional(),
    status: z.enum(GRN_STATUSES).optional(),
    // "Every GRN cut against this receipt" — the reconciliation read, and the reason
    // `grns.inward_id` is deliberately not unique.
    inwardId: z.string().uuid().optional(),
    createdFrom: dateBoundary.optional(),
    createdTo: dateBoundary.optional(),
    sort: z.enum(['asc', 'desc']).default('desc'),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict()
  .superRefine((query, ctx) => {
    if (
      query.createdFrom &&
      query.createdTo &&
      Date.parse(query.createdFrom) > Date.parse(query.createdTo)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['createdTo'],
        message: 'createdTo must not be before createdFrom',
      });
    }
  });

export type ListGrnsQuery = z.infer<typeof listGrnsQuerySchema>;

// --- Responses --------------------------------------------------------------

export const grnLineSchema = z
  .object({
    id: z.string().uuid(),
    lineNo: z.number().int(),
    // The receipt line this package came out of. The client resolves the part through it, which
    // is why the GRN line stores no copy of the identity.
    inwardLineId: z.string().uuid(),
    // Echoed from the receipt line so a label can be rendered without a second request. Read
    // through the link, never stored on this row.
    mpn: z.string().nullable(),
    manufacturer: z.string().nullable(),
    description: z.string().nullable(),
    cpn: z.string().nullable().optional(),
    msl: z.string().nullable().optional(),
    rohsStatus: z.string().nullable().optional(),
    materialCode: z.string().nullable().optional(),
    lotNumber: z.string().nullable(),
    packaging: z.enum(COMPONENT_PACKAGING_TYPES).nullable(),
    receivedQty: z.number().int(),
    // Null until inspected. NULL means "not yet judged", which is different from a judged zero:
    // zero accepted means the whole package was rejected.
    acceptedQty: z.number().int().nullable(),
    rejectedQty: z.number().int().nullable(),
    shelfLifeApplicable: z.boolean().optional(),
    shelfLifeDuration: z.number().int().nullable().optional(),
    shelfLifeUnit: z.string().nullable().optional(),
    manufacturingDate: z.string().datetime().nullable().optional(),
    expiryDate: z.string().datetime().nullable().optional(),
    createdAt: z.string().datetime(),
  })
  .openapi('GrnLine');

export const grnSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    grnNumber: z.string(),
    status: z.enum(GRN_STATUSES),
    inwardId: z.string().uuid(),
    // Carried so a client can show which receipt this came from without a second request.
    inwardNumber: z.string(),
    vendorName: z.string().nullable(),
    remarks: z.string().nullable(),
    cancellationReason: z.string().nullable(),
    createdByMembershipId: z.string().uuid().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    lines: z.array(grnLineSchema),
    /**
     * Package line numbers whose quantity was NOT credited to stock.
     *
     * Populated by ISSUE, which is where stock is credited; empty on a freshly created draft
     * because nothing has moved yet. Reported rather than hidden: stock is keyed by MPN, so
     * material identified only by a description has nothing to key on and is skipped.
     */
    notStockedLineNos: z.array(z.number().int()),
  })
  .openapi('Grn');

export const grnSummarySchema = z
  .object({
    id: z.string().uuid(),
    grnNumber: z.string(),
    status: z.enum(GRN_STATUSES),
    inwardId: z.string().uuid(),
    inwardNumber: z.string(),
    vendorName: z.string().nullable(),
    // Computed in SQL: a list of twenty GRNs should not fetch every package to count them.
    lineCount: z.number().int(),
    receivedQtyTotal: z.number().int(),
    createdAt: z.string().datetime(),
  })
  .openapi('GrnSummary');

export const grnListSchema = z
  .object({
    grns: z.array(grnSummarySchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('GrnList');
