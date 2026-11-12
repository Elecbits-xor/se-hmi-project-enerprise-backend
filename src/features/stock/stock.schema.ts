import {
  BIN_PURPOSES,
  LOT_KINDS,
  QUALITY_STATES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Request and response schemas for stock.
 *
 * There is deliberately NO field named `available` anywhere in this file. `quantity` is ON
 * HAND — physical, including quarantined, rejected and expired material — and what may actually
 * be issued is a different question with its own filters. One word for two meanings is how a
 * screen ends up authorising an issue against material somebody has already rejected.
 */

// --- Shared groups ----------------------------------------------------------

/**
 * Where a quantity is going, and how much of it.
 *
 * `quantity` is an INTEGER in the item's base unit — mm for wire, grams for paste. A request
 * in any other unit is refused rather than converted: conversions live on a table that does not
 * exist yet, and a silent guess at what "2 reels" means is worse than an error.
 */
const placementShape = {
  toBinId: z.string().uuid(),
  quantity: z.number().int().positive(),
};

export const putawaySchema = z
  .object({
    materialId: z.string().uuid(),
    /** Required when the item is lot-tracked, refused when it is not. Enforced in the service. */
    lotId: z.string().uuid().nullish(),
    fromBinId: z.string().uuid(),
    /**
     * A SPLIT is allowed, because 5,000 pieces legitimately go to more than one bin. All of them
     * post in one transaction: if any placement breaks a bin or zone rule the whole move is
     * refused, rather than leaving half a reel on a shelf it should not be on.
     */
    placements: z.array(z.object(placementShape)).min(1).max(20),
    note: z.string().trim().max(500).optional(),
    /**
     * A destination whose category rule does not take this part is refused (409
     * BIN_CATEGORY_MISMATCH) unless this says the person chose it knowingly.
     */
    allowCategoryMismatch: z.boolean().optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const seen = new Set<string>();
    body.placements.forEach((p, i) => {
      if (p.toBinId === body.fromBinId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['placements', i, 'toBinId'],
          message: 'A put-away must move the material somewhere else',
        });
      }
      if (seen.has(p.toBinId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['placements', i, 'toBinId'],
          message: 'Name each destination bin once, with the total for that bin',
        });
      }
      seen.add(p.toBinId);
    });
  });

/**
 * Why a counted quantity differs from the system's. A closed list rather than free text so the
 * adjustments can be reported on; the note beside it carries the specifics.
 */
export const STOCK_ADJUSTMENT_REASONS = [
  'count_mismatch',
  'damaged',
  'lost',
  'found',
  'data_entry_error',
] as const;
export type StockAdjustmentReason = (typeof STOCK_ADJUSTMENT_REASONS)[number];

/**
 * Correct one position to what is physically there.
 *
 * The caller states the COUNTED quantity, not a delta: a delta typed by hand is a sum the
 * operator can get wrong, while a count is what they actually have in front of them. The service
 * works out the difference.
 *
 * `systemQuantity` is the figure the operator was looking at when they counted. If the position
 * has moved since, the count was made against a different number and is refused rather than
 * applied — which is also what stops a double-clicked submit from posting twice.
 */
export const adjustStockSchema = z
  .object({
    positionId: z.string().uuid(),
    systemQuantity: z.number().int().min(0),
    countedQuantity: z.number().int().min(0),
    // Both optional, as on add-stock: the count is what matters, and a blank note is no note.
    reason: z.enum(STOCK_ADJUSTMENT_REASONS).optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine((body) => body.countedQuantity !== body.systemQuantity, {
    path: ['countedQuantity'],
    message: 'The counted quantity matches the system. There is nothing to adjust.',
  });

/**
 * Stock a part already sits in when it is first listed: no PO, no GRN, no inspection behind it.
 *
 * `lotCode` is optional because old stock often has no readable label; the service then names
 * the batch after the day it was keyed in. `receivedAt` is when the goods physically arrived,
 * kept on the lot so ageing is measured from the shelf rather than from the day of data entry.
 */
export const openingStockLineSchema = z
  .object({
    binId: z.string().uuid(),
    lotCode: z.string().trim().min(1).max(100).optional(),
    receivedAt: z.string().datetime().optional(),
    quantity: z.number().int().positive(),
  })
  .strict();

export const openingStockSchema = z
  .object({
    lines: z.array(openingStockLineSchema).min(1).max(50),
    note: z.string().trim().min(1).max(500),
  })
  .strict();

/**
 * Stock of an existing part put on a bin by hand: material found, or never booked. The lines are
 * the opening-stock shape.
 *
 * Reason and note are both optional: the person adding stock is often on the floor and may have
 * nothing to say beyond the quantity. When either is sent it is kept on the posting. A blank note is
 * the same as none.
 */
export const addStockSchema = z
  .object({
    materialId: z.string().uuid(),
    lines: z.array(openingStockLineSchema).min(1).max(50),
    reason: z.enum(STOCK_ADJUSTMENT_REASONS).optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export const listPendingPutawayQuerySchema = z
  .object({
    warehouseId: z.string().uuid().optional(),
    /**
     * Narrow to one inspection. The IQC screen uses this to decide whether there is anything left
     * to put away — a task whose material is already shelved returns nothing, which is what lets
     * the button disappear instead of being offered forever.
     */
    iqcTaskId: z.string().uuid().optional(),
  })
  .strict();

export const listPositionsQuerySchema = z
  .object({
    materialId: z.string().uuid().optional(),
    binId: z.string().uuid().optional(),
    warehouseId: z.string().uuid().optional(),
    lotId: z.string().uuid().optional(),
    qualityState: z.enum(QUALITY_STATES).optional(),
    // Everything one inspection produced, resolved through the lot it created. What the IQC
    // screen asks with, since a task id is all it has.
    iqcTaskId: z.string().uuid().optional(),
    // `free_issue` is the free-issue register: customer material we hold. Filtering on the lot
    // means lot-less stock drops out, which is correct — stock with no lot is ours.
    lotKind: z.enum(LOT_KINDS).optional(),
    // A zeroed position is kept for its ageing history; a picking screen wants it hidden, a
    // reconciliation wants to see the bin that has just emptied.
    includeEmpty: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => v === 'true'),
  })
  .strict();

// --- Responses --------------------------------------------------------------

export const stockPositionSchema = z
  .object({
    id: z.string().uuid(),
    materialId: z.string().uuid(),
    itemName: z.string(),
    materialCode: z.string(),
    binId: z.string().uuid(),
    binCode: z.string(),
    warehouseId: z.string().uuid(),
    lotId: z.string().uuid().nullable(),
    lotCode: z.string().nullable(),
    expiresAt: z.string().nullable(),
    /** The lot is past its expiry: on the shelf, but not usable. Same rule as usable stock. */
    isExpired: z.boolean(),
    qualityState: z.enum(QUALITY_STATES),
    /**
     * WHO OWNS THIS STOCK. `free_issue` is the customer's material held for their project: it
     * must not be sold, valued as ours, or issued to a different project. NULL `lotKind` means
     * the position carries no lot, which only happens for an item tracked as `none` — and that
     * stock is ours.
     */
    lotKind: z.enum(LOT_KINDS).nullable(),
    ownerOrgId: z.string().uuid().nullable(),
    ownerProjectId: z.string().uuid().nullable(),
    /** ON HAND, in the item's base unit. Never a figure anything may be issued against. */
    quantity: z.number().int(),
    firstReceivedAt: z.string().nullable(),
    lastMovementAt: z.string().nullable(),
  })
  .openapi('StockPosition');

export const stockPositionListSchema = z
  .object({ positions: z.array(stockPositionSchema) })
  .openapi('StockPositionList');

export const pendingPutawaySchema = z
  .object({
    positionId: z.string().uuid(),
    materialId: z.string().uuid(),
    itemName: z.string(),
    materialCode: z.string(),
    mpn: z.string().nullable(),
    binId: z.string().uuid(),
    binCode: z.string(),
    warehouseId: z.string().uuid(),
    lotId: z.string().uuid().nullable(),
    lotCode: z.string().nullable(),
    expiresAt: z.string().nullable(),
    qualityState: z.enum(QUALITY_STATES),
    /**
     * WHO OWNS THIS STOCK. `free_issue` is the customer's material held for their project: it
     * must not be sold, valued as ours, or issued to a different project. NULL `lotKind` means
     * the position carries no lot, which only happens for an item tracked as `none` — and that
     * stock is ours.
     */
    lotKind: z.enum(LOT_KINDS).nullable(),
    ownerOrgId: z.string().uuid().nullable(),
    ownerProjectId: z.string().uuid().nullable(),
    quantity: z.number().int(),
    firstReceivedAt: z.string().nullable(),
  })
  .openapi('PendingPutaway');

export const pendingPutawayListSchema = z
  .object({ pending: z.array(pendingPutawaySchema) })
  .openapi('PendingPutawayList');

export const putawayResultSchema = z
  .object({
    transactionId: z.string().uuid(),
    /** `STX-EL-000001`. Null only when a posting from before numbering is reused. */
    transactionNo: z.string().nullable(),
    /** False when an identical put-away had already been posted and this call changed nothing. */
    posted: z.boolean(),
    positions: z.array(stockPositionSchema),
  })
  .openapi('PutawayResult');

export const stockAdjustmentResultSchema = z
  .object({
    transactionId: z.string().uuid(),
    transactionNo: z.string().nullable(),
    posted: z.boolean(),
    /** The adjusted position as it now stands. */
    position: stockPositionSchema,
  })
  .openapi('StockAdjustmentResult');

export const stockAddResultSchema = z
  .object({
    transactionId: z.string().uuid(),
    transactionNo: z.string().nullable(),
    posted: z.boolean(),
    /** Every position of the part after the posting, so the screen redraws without a refetch. */
    positions: z.array(stockPositionSchema),
  })
  .openapi('StockAddResult');

export const listMovementsQuerySchema = z
  .object({
    materialId: z.string().uuid(),
    // Counted in postings, not legs: a two-leg move is one entry and never split across pages.
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

export const stockMovementSchema = z
  .object({
    id: z.string().uuid(),
    transactionId: z.string().uuid(),
    transactionNo: z.string().nullable(),
    kind: z.string(),
    /** What the operator wrote on the posting. Always present on an adjustment. */
    note: z.string().nullable(),
    binCode: z.string(),
    /*
     * What that bin is FOR, so a reader can tell the dock from a shelf. A receipt and an
     * inspection both name the RECEIVING bin — the goods were at the dock, not on a rack — and
     * without this the ledger prints a bin code that reads like any other storage location.
     * Null for an ordinary bin the org named itself.
     */
    binPurpose: z.enum(BIN_PURPOSES).nullable(),
    lotCode: z.string().nullable(),
    qualityState: z.enum(QUALITY_STATES),
    /** Signed: positive into the bin, negative out of it. */
    quantity: z.number().int(),
    balanceAfter: z.number().int(),
    createdAt: z.string().datetime(),
  })
  .openapi('StockMovement');

export const stockMovementListSchema = z
  .object({
    movements: z.array(stockMovementSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('StockMovementList');

export type PutawayInput = z.infer<typeof putawaySchema>;
export type AdjustStockInput = z.infer<typeof adjustStockSchema>;
export type OpeningStockInput = z.infer<typeof openingStockSchema>;
export type AddStockInput = z.infer<typeof addStockSchema>;
export type ListMovementsQuery = z.infer<typeof listMovementsQuerySchema>;
export type ListPendingPutawayQuery = z.infer<typeof listPendingPutawayQuerySchema>;
export type ListPositionsQuery = z.infer<typeof listPositionsQuerySchema>;
