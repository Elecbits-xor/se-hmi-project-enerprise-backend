import { PROJECT_TYPES, QUALITY_STATES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

export const NCR_SEVERITIES = ['major', 'minor'] as const;
export type NcrSeverity = (typeof NCR_SEVERITIES)[number];

export const NCR_STATUSES = ['open', 'disposition_approved', 'closed'] as const;
export type NcrStatus = (typeof NCR_STATUSES)[number];

export const NCR_DISPOSITIONS = [
  'return_to_vendor',
  'scrap',
  'use_as_is',
  'rework',
  'sorting',
] as const;
export type NcrDisposition = (typeof NCR_DISPOSITIONS)[number];

// --- Request Schemas --------------------------------------------------------

/**
 * An NCR is always the consequence of a failed incoming inspection, so the IQC task is the one
 * field the caller MUST supply. Part, vendor and material kind are deliberately absent: they are
 * read off the inspection server-side, which is what stops a report from describing a different
 * lot than the one that failed. Severity and deficiency are optional overrides on top of what the
 * inspection already implies.
 */
export const createNcrSchema = z.object({
  iqcTaskId: z.string().uuid('Pick the failed IQC inspection this NCR is for'),
  severity: z
    .enum(NCR_SEVERITIES, { error: 'Severity must be either "major" or "minor"' })
    .optional(),
  description: z.string().min(1, 'Deficiency description is required').optional(),
  dueDate: z.string().date().optional().nullable(),
});
export type CreateNcrInput = z.infer<typeof createNcrSchema>;

export const listEligibleIqcTasksQuerySchema = z.object({
  search: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListEligibleIqcTasksQuery = z.infer<typeof listEligibleIqcTasksQuerySchema>;

export const updateNcrSchema = z.object({
  severity: z.enum(NCR_SEVERITIES).optional(),
  description: z.string().min(1).optional(),
  vendorName: z.string().nullish(),
  mpn: z.string().nullish(),
  dueDate: z.string().date().optional().nullable(),
  bumpRevision: z.boolean().optional(),
});
export type UpdateNcrInput = z.infer<typeof updateNcrSchema>;

export const approveDispositionSchema = z.object({
  disposition: z.enum(NCR_DISPOSITIONS, {
    error: 'Valid disposition choice is required',
  }),
  dispositionNotes: z.string().nullish(),
});
export type ApproveDispositionInput = z.infer<typeof approveDispositionSchema>;

/**
 * Closing says the physical work is done, and that is when the material actually moves.
 *
 * `sortedGoodQty` is required for a `sorting` disposition and meaningless for the others: a sort
 * ends in TWO piles, and the quantity found good is the only part of that outcome nobody can
 * derive. The rest stays `rejected` and waits for its own disposition.
 */
export const closeNcrSchema = z
  .object({
    sortedGoodQty: z.number().int().nonnegative().optional(),
    /*
     * Which scrap location the condemned material goes to.
     *
     * Required only where the warehouse has more than one, which the close refuses until it is
     * named (`SCRAP_BIN_REQUIRED`, carrying the options). One cage needs no decision, and no
     * cage at all leaves the stock where it stands rather than blocking the disposition.
     */
    scrapBinId: z.string().uuid().optional(),
    /*
     * The warehouse the delivery is in, for a receipt that never named one. Its stock was not
     * booked at the GRN, so closing books it here first (`WAREHOUSE_REQUIRED` until it is named).
     */
    warehouseId: z.string().uuid().optional(),
  })
  .strict();
export type CloseNcrInput = z.infer<typeof closeNcrSchema>;

export const listNcrsQuerySchema = z.object({
  status: z.enum(NCR_STATUSES).optional(),
  severity: z.enum(NCR_SEVERITIES).optional(),
  materialKind: z.string().optional(),
  iqcTaskId: z.string().uuid().optional(),
  search: z.string().optional(),
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListNcrsQuery = z.infer<typeof listNcrsQuerySchema>;

// --- Response Schemas -------------------------------------------------------

/**
 * WHAT THE DISPOSITION DID TO THE MATERIAL, read back from the stock ledger.
 *
 * Present only once the NCR is closed, because that is when the goods move. Stated from the
 * posting rather than from the disposition column so the page cannot claim material was scrapped
 * when the transaction that would have scrapped it was never written.
 *
 * `movements` is one row per leg exactly as the ledger recorded them: a negative out of
 * `rejected` and, for every disposition except a return to the vendor, a positive into whatever
 * state the decision lands in.
 */
export const ncrMaterialOutcomeSchema = z
  .object({
    transactionNo: z.string().nullable(),
    reason: z.string(),
    postedAt: z.string(),
    /** Units that left `rejected`. The sum of the negative legs, as a positive number. */
    quantity: z.number().int(),
    movements: z.array(
      z.object({
        binCode: z.string(),
        lotCode: z.string().nullable(),
        qualityState: z.enum(QUALITY_STATES),
        quantity: z.number().int(),
      }),
    ),
  })
  .openapi('NcrMaterialOutcome');
export type NcrMaterialOutcome = z.infer<typeof ncrMaterialOutcomeSchema>;

export const ncrResponseSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    ncrNumber: z.string(),
    revisionNumber: z.number().int(),
    materialKind: z.string(),
    mpn: z.string().nullable(),
    vendorName: z.string().nullable(),
    iqcTaskId: z.string().uuid().nullable(),
    iqcTaskNumber: z.string().nullable().optional(),
    /** The inspection's failed count when the report was raised. Fixed from then on. */
    affectedQty: z.number().int(),
    /**
     * The project the material was received for, fixed when the report was raised. Null for
     * stock bought for no project. `isOwn` is false on free issue, where the project belongs to
     * the org that sent the material and cannot be opened from here.
     */
    project: z
      .object({
        id: z.string().uuid(),
        name: z.string().nullable(),
        type: z.enum(PROJECT_TYPES),
        isOwn: z.boolean(),
      })
      .nullable(),
    severity: z.enum(NCR_SEVERITIES),
    description: z.string(),
    dueDate: z.string().nullable(),
    disposition: z.enum(NCR_DISPOSITIONS).nullable(),
    dispositionNotes: z.string().nullable(),
    dispositionApprovedAt: z.string().nullable(),
    dispositionApprovedByName: z.string().nullable(),
    status: z.enum(NCR_STATUSES),
    issuedByName: z.string(),
    closedAt: z.string().nullable(),
    closedByName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    /** The return note this report's material went back on, if one has been issued. */
    vendorReturnNoteId: z.string().uuid().nullable(),
    vendorReturnNoteNumber: z.string().nullable(),
    /** Null until the NCR is closed, and null on a list row, which does not read the ledger. */
    materialOutcome: ncrMaterialOutcomeSchema.nullable().optional(),
  })
  .openapi('NcrResponse');
export type NcrResponse = z.infer<typeof ncrResponseSchema>;

export const ncrListResponseSchema = z
  .object({
    items: z.array(ncrResponseSchema),
    total: z.number().int(),
  })
  .openapi('NcrListResponse');
export type NcrListResponse = z.infer<typeof ncrListResponseSchema>;

export const ncrSummaryResponseSchema = z
  .object({
    all: z.number().int(),
    open: z.number().int(),
    dispositionApproved: z.number().int(),
    closed: z.number().int(),
    major: z.number().int(),
    minor: z.number().int(),
  })
  .openapi('NcrSummaryResponse');
export type NcrSummaryResponse = z.infer<typeof ncrSummaryResponseSchema>;

/**
 * One row of the "which inspection is this NCR for?" picker.
 *
 * Carries the identifying metadata the chooser needs to tell two failed lots apart, plus the
 * severity and deficiency text the server would write anyway — handed over so the form can show
 * them as editable defaults instead of making the user guess and the server silently overrule.
 */
export const eligibleIqcTaskResponseSchema = z
  .object({
    id: z.string().uuid(),
    taskNumber: z.string(),
    status: z.string(),
    materialKind: z.string(),
    mpn: z.string().nullable(),
    vendorName: z.string().nullable(),
    lotNumber: z.string().nullable(),
    grnNumber: z.string().nullable(),
    inspectedQty: z.number().int(),
    failedQty: z.number().int(),
    inspectedAt: z.string().nullable(),
    suggestedSeverity: z.enum(NCR_SEVERITIES),
    suggestedDescription: z.string(),
  })
  .openapi('EligibleIqcTaskResponse');
export type EligibleIqcTaskResponse = z.infer<typeof eligibleIqcTaskResponseSchema>;

export const eligibleIqcTaskListResponseSchema = z
  .object({
    items: z.array(eligibleIqcTaskResponseSchema),
    total: z.number().int(),
  })
  .openapi('EligibleIqcTaskListResponse');
export type EligibleIqcTaskListResponse = z.infer<
  typeof eligibleIqcTaskListResponseSchema
>;
