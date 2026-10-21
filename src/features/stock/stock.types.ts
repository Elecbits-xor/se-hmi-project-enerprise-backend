import type { z } from 'zod';
import type {
  pendingPutawayListSchema,
  pendingPutawaySchema,
  putawayResultSchema,
  stockAddResultSchema,
  stockAdjustmentResultSchema,
  stockMovementSchema,
  stockPositionListSchema,
  stockPositionSchema,
} from './stock.schema.js';
import type {
  QualityState,
  StockSourceKind,
  StockTransactionKind,
} from '../../shared/constants/constants.js';

/**
 * One leg of a posting: a signed quantity landing on one stock position.
 *
 * The four identity fields are the position grain minus `warehouse_id`, which the service
 * derives from the bin rather than accepting — a caller that could name both could name a bin
 * in one warehouse and a warehouse id from another, and the composite foreign keys would catch
 * it only after the balance had already been computed against the wrong row.
 */
export type StockLeg = {
  materialId: string;
  /**
   * The FORM and the CARRIER — both part of the position grain, so a leg that omits them lands on
   * the "unspecified" pile rather than on the reel somebody actually picked from. Optional because
   * most postings do not know either: a GRN receipt names a bin, not a reel.
   */
  materialPackagingId?: string | null;
  containerId?: string | null;
  binId: string;
  /** Required when the item's tracking method is `lot`; refused when it is `none`. */
  lotId?: string | null;
  qualityState: QualityState;
  /** Signed, in the item's base unit. Never zero. */
  quantity: number;
};

/**
 * Everything one posting needs. The ONLY shape that may change a stock quantity — see
 * `postTransaction` in the service.
 */
export type PostStockInput = {
  orgId: string;
  reason: StockTransactionKind;
  sourceKind?: StockSourceKind | null;
  sourceId?: string | null;
  /**
   * What makes a retry or a double-clicked approval post once. Derive it from the INTENT
   * (`iqc-release:<taskId>`), never from a random value, or a retry will mint a new key and
   * post a second time.
   */
  idempotencyKey?: string | null;
  note?: string | null;
  membershipId?: string | null;
  legs: StockLeg[];
};

export type PostStockResult = {
  transactionId: string;
  /** `STX-EL-000001`. Null only when a posting from before numbering is reused. */
  transactionNo: string | null;
  /** False when an existing transaction with the same idempotency key was found and reused. */
  posted: boolean;
};

/**
 * Response types, inferred from the Zod schemas so the type, the runtime shape and the OpenAPI
 * document share one definition.
 */
export type StockPosition = z.infer<typeof stockPositionSchema>;
export type StockPositionList = z.infer<typeof stockPositionListSchema>;
export type StockMovement = z.infer<typeof stockMovementSchema>;
export type PendingPutaway = z.infer<typeof pendingPutawaySchema>;
export type PendingPutawayList = z.infer<typeof pendingPutawayListSchema>;
export type PutawayResult = z.infer<typeof putawayResultSchema>;
export type StockAdjustmentResult = z.infer<typeof stockAdjustmentResultSchema>;
export type StockAddResult = z.infer<typeof stockAddResultSchema>;
