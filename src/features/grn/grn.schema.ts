import {
  GRN_STATUSES,
  INWARD_DISCREPANCY_CATEGORIES,
  MATERIAL_KINDS,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/** Request and response schemas for goods receiving notes. */

/**
 * Whether a carton's shelf life ends after it begins. Strictly after, matching
 * `lots_expiry_after_manufacture_chk`.
 *
 * Checked at the door because that constraint only meets the dates when the GRN is issued and its
 * lot is born. A bad pair used to be saved without complaint and then fail there, after the
 * document was already issued, leaving it with no stock and no way to correct the carton.
 */
export const isShelfLifeInOrder = (
  manufacturingDate: string | Date | null | undefined,
  expiryDate: string | Date | null | undefined,
): boolean =>
  !manufacturingDate ||
  !expiryDate ||
  new Date(expiryDate).getTime() > new Date(manufacturingDate).getTime();

const SHELF_LIFE_ORDER_MESSAGE = 'Expiry date must be after the manufacturing date';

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
/** The message a split that does not account for its carton is refused with, on every path. */
export const splitMismatchMessage = (
  accepted: number,
  rejected: number,
  received: number,
) =>
  `Accepted (${accepted}) plus rejected (${rejected}) must equal the ${received} received in this carton`;

/** Accepted plus rejected must be exactly what the carton held: every piece is one or the other. */
const checkSplitAccountsForAll = (
  line: { receivedQty: number; acceptedQty: number; rejectedQty: number },
  ctx: z.RefinementCtx,
): void => {
  if (line.acceptedQty + line.rejectedQty !== line.receivedQty) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['acceptedQty'],
      message: splitMismatchMessage(line.acceptedQty, line.rejectedQty, line.receivedQty),
    });
  }
};

const createGrnLineSchema = z
  .object({
    inwardLineId: z.string().uuid(),
    // Read off THIS package's label. Unvalidated text — a supplier's lot format is the
    // supplier's business, and a pattern check would block receiving over a label nobody can
    // change. Optional because not every package carries one.
    lotNumber: z.string().trim().min(1).max(200).optional(),
    /*
     * The maker's own lot, where the package shows both. A distributor re-reels and re-labels, so
     * `lotNumber` above traces only as far back as them — a manufacturer's recall names this one.
     * Optional, and best left empty by a clerk who cannot tell the two numbers apart.
     */
    manufacturerLotCode: z.string().trim().min(1).max(200).optional(),
    /*
     * The manufacturing date code READ OFF THIS PACKAGE — "2625" for week 25 of 2026.
     *
     * It belongs on the carton, not only on the receipt line: a receipt line covers what was
     * ordered, and two cartons of the same part routinely carry two different date codes. Without
     * it here the label could only print a code somebody typed at the gate, or none at all.
     */
    dateCode: z.string().trim().min(1).max(50).optional(),
    // The physical form this package arrived in (cut tape, reel, tray…).
    // Optional — defaults to 'bulk' when posted to inventory.
    packagingId: z.string().uuid().optional(),
    /*
     * The clerk's three bench checks on this package. Not the IQC verdict — these are recorded
     * when the carton is opened, and they are what an accepted/rejected split is reasoned from.
     */
    manufacturerVerified: z.boolean().default(false),
    physicalConditionVerified: z.boolean().default(false),
    lotInformationVerified: z.boolean().default(false),
    // Strictly positive: a GRN line exists because a package is in somebody's hands, so unlike a
    // receipt line there is no "zero arrived" case to record. A package of nothing is not a
    // package.
    receivedQty: z.number().int().positive(),
    /*
     * The store's split of the package: how much of what arrived is usable and how much was
     * turned away at the dock. REQUIRED, and the two must add up to `receivedQty` exactly.
     *
     * Required because a GRN has to account for every piece it records. When the split was
     * optional, a carton of 100 saved as 95 accepted and nothing rejected left five pieces that
     * were neither good nor bad nor anywhere — and a carton with no split at all sent its whole
     * count to IQC however much the dock had already turned away.
     *
     * It does not shortcut inspection. Issuing still generates IQC tasks and IQC still writes the
     * final numbers over these — what is recorded here is the receiving clerk's count, not a pass.
     */
    acceptedQty: z.number().int().min(0),
    rejectedQty: z.number().int().min(0),
    // Shelf life fields
    shelfLifeApplicable: z.boolean().optional(),
    shelfLifeDuration: z.number().int().positive().nullish(),
    shelfLifeUnit: z.string().trim().max(50).nullish(),
    manufacturingDate: z.string().datetime().nullish(),
    expiryDate: z.string().datetime().nullish(),
  })
  .strict()
  .superRefine((line, ctx) => {
    // Unlike the patch path there is no stored row to merge first, so the whole split is in
    // front of us and is checked here, in terms a caller can act on.
    checkSplitAccountsForAll(line, ctx);
    if (!isShelfLifeInOrder(line.manufacturingDate, line.expiryDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expiryDate'],
        message: SHELF_LIFE_ORDER_MESSAGE,
      });
    }
  });

/**
 * Cut a GRN from a receipt.
 *
 * `lines` is required and non-empty: a GRN with no packages is a number spent on nothing, and the
 * document exists to say what was physically labelled.
 *
 * The receipt comes from the PATH, not the body. One authoritative source: a body field could
 * disagree with the URL, and then either the route is lying or the payload is.
 *
 * What the body cannot set: `grnNumber` (allocated from the org's counter), `status` (derived:
 * the document issues itself unless `discrepancies` holds it), and `orgId` (from the caller's
 * membership).
 *
 * `discrepancies` are the mismatches the clerk flagged while counting these cartons (wrong part,
 * damaged, mislabelled). They are filed against the line in the same transaction as the document,
 * and any one of them keeps it a draft, out of inspection, until the notes are resolved.
 */
export const createGrnSchema = z
  .object({
    remarks: z.string().trim().max(2000).optional(),
    lines: z.array(createGrnLineSchema).min(1).max(500),
    discrepancies: z
      .array(
        z
          .object({
            category: z.enum(INWARD_DISCREPANCY_CATEGORIES),
            remarks: z.string().trim().max(2000).optional(),
          })
          .strict(),
      )
      .max(20)
      .optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    /*
     * The same package may not appear twice in one document.
     *
     * Checked here as well as against the database, because the stored check cannot see a payload
     * that repeats a carton before any of it is written. Keyed on (line, lot) for the same reason
     * the stored one is: one receipt line is legitimately several packages, and the lot is what
     * tells them apart. Unlotted cartons are exempt — there is nothing to compare them on.
     */
    /*
     * A GRN documents ONE receipt line.
     *
     * Its cartons may be several - a line split across reels, each with its own lot - but they
     * all belong to the same line, so the document answers "what arrived against line 2" rather
     * than spanning a delivery. Checked on the payload because the stored guard can only speak
     * for lines already written.
     */
    const lineIds = new Set(body.lines.map((line) => line.inwardLineId));
    if (lineIds.size > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['lines'],
        message: `A GRN covers one receipt line, but these cartons span ${lineIds.size}. Cut a document per line.`,
      });
    }

    const seen = new Set<string>();
    body.lines.forEach((line, index) => {
      if (!line.lotNumber) return;
      const key = `${line.inwardLineId}::${line.lotNumber}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['lines', index, 'lotNumber'],
          message: `Lot ${line.lotNumber} is already on another carton of this receipt line`,
        });
      }
      seen.add(key);
    });
  });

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
 * `acceptedQty`/`rejectedQty` cannot be cleared: every carton accounts for all it holds, so the
 * split can be corrected but not withdrawn. When any of the three quantities is sent, the stored
 * row and the patch together must still add up exactly — see `updateLine` in the service.
 *
 * Draft only. Once issued the labels are out and the stock has moved, so a correction is a
 * cancellation and a new document, never an edit.
 */
export const updateGrnLineSchema = z
  .object({
    lotNumber: z.string().trim().min(1).max(200).nullish(),
    manufacturerLotCode: z.string().trim().min(1).max(200).nullish(),
    // Read off this package; see the create schema. Nullable, to clear a code typed in error.
    dateCode: z.string().trim().min(1).max(50).nullish(),
    packagingId: z.string().uuid().nullish(),
    manufacturerVerified: z.boolean().optional(),
    physicalConditionVerified: z.boolean().optional(),
    lotInformationVerified: z.boolean().optional(),
    receivedQty: z.number().int().positive().optional(),
    acceptedQty: z.number().int().min(0).optional(),
    rejectedQty: z.number().int().min(0).optional(),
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
    manufacturerLotCode: z.string().trim().min(1).max(200).optional(),
    // Read off this package; kept in step with `createGrnLineSchema` for the reason below.
    dateCode: z.string().trim().min(1).max(50).optional(),
    packagingId: z.string().uuid().optional(),
    receivedQty: z.number().int().positive(),
    manufacturerVerified: z.boolean().default(false),
    physicalConditionVerified: z.boolean().default(false),
    lotInformationVerified: z.boolean().default(false),
    /*
     * Same split the first carton may carry, for the same reason: the bench records what it can
     * see when the box is opened, whichever carton it is. Kept in step with `createGrnLineSchema`
     * deliberately — the two schemas describe ONE domain object, and the form posts the same
     * payload to both routes, so a field on one and not the other is a 400 on the second carton
     * only.
     */
    acceptedQty: z.number().int().min(0),
    rejectedQty: z.number().int().min(0),
    shelfLifeApplicable: z.boolean().optional(),
    shelfLifeDuration: z.number().int().positive().nullish(),
    shelfLifeUnit: z.string().trim().max(50).nullish(),
    manufacturingDate: z.string().datetime().nullish(),
    expiryDate: z.string().datetime().nullish(),
  })
  .strict()
  .superRefine((line, ctx) => {
    // Mirrors the create path.
    checkSplitAccountsForAll(line, ctx);
    if (!isShelfLifeInOrder(line.manufacturingDate, line.expiryDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expiryDate'],
        message: SHELF_LIFE_ORDER_MESSAGE,
      });
    }
  });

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

/**
 * Which labels to print, and on what sticker.
 *
 * `scope=line` is one carton's label; `scope=part` is every carton of that line's part on this GRN
 * (a part that arrived as several lots is one carton per lot), the screen's "Download all".
 * Inches, because label stock is sold and loaded in inches; bounded to sizes a label printer takes.
 */
export const grnLabelsQuerySchema = z
  .object({
    lineId: z.string().uuid(),
    scope: z.enum(['line', 'part']).default('line'),
    widthIn: z.coerce.number().min(0.5).max(12).default(3),
    heightIn: z.coerce.number().min(0.5).max(12).default(2),
  })
  .strict();

export type GrnLabelsQuery = z.infer<typeof grnLabelsQuerySchema>;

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
    // The receipt line's material kind, so a screen can tell a board (which has no MPN by
    // design) from a component that arrived unidentified.
    materialKind: z.enum(MATERIAL_KINDS).nullable(),
    manufacturer: z.string().nullable(),
    description: z.string().nullable(),
    cpn: z.string().nullable().optional(),
    msl: z.string().nullable().optional(),
    rohsStatus: z.string().nullable().optional(),
    materialCode: z.string().nullable().optional(),
    // The category the part is, or will be, filed under at IQC (same rule as the inward line).
    category: z.object({ code: z.string(), name: z.string() }).nullable(),
    lotNumber: z.string().nullable(),
    manufacturerLotCode: z.string().nullable(),
    /** The maker's YYWW marking. The package's own, or the gate's reading where it has none. */
    dateCode: z.string().nullable().optional(),
    manufacturerVerified: z.boolean(),
    physicalConditionVerified: z.boolean(),
    lotInformationVerified: z.boolean(),
    // The form's NAME, resolved from packaging_id — a uuid would make the client look it up.
    packaging: z.string().nullable(),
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
    // Resolved from the membership, for the receiving label's "Receiver". Null where the member
    // has since been removed, or on a row no person authored.
    createdByName: z.string().nullable(),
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
