import createError from 'http-errors';
import {
  createStockRepository,
  isInsufficientStockError,
  type StockRepository,
} from './stock.repository.js';
import type {
  AddStockInput,
  AdjustStockInput,
  ListPendingPutawayQuery,
  ListPositionsQuery,
  OpeningStockInput,
  StockAdjustmentReason,
} from './stock.schema.js';
import type { PostStockInput, PostStockResult, StockLeg } from './stock.types.js';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import { toPendingPutaway, toStockMovement, toStockPosition } from './stock.dto.js';
import type {
  PendingPutawayList,
  PutawayResult,
  StockAddResult,
  StockAdjustmentResult,
  StockPositionList,
} from './stock.types.js';
import { STOCK_TRANSACTION_CODE_HEAD } from '../../shared/constants/constants.js';
import type { QualityState } from '../../shared/constants/constants.js';
import type { StockTransactionKind } from '../../shared/constants/constants.js';
import { NO_SERIES } from '../../shared/helpers/document-series.js';
import { allocateTaggedOrgCode } from '../org-codes/org-code.repository.js';
import { createStorageRulesRepository } from '../facilities/storage-rules.repository.js';
import {
  createStorageRulesService,
  type StorageRulesService,
} from '../facilities/storage-rules.service.js';

/**
 * THE POSTING PATH — the only code in this repository permitted to change a stock quantity.
 *
 * Put-away, the IQC release, an issue to a project, a GRN cancellation and a manual adjustment
 * are all the same write with a different `reason`. That is the point: the previous model had
 * four separate paths, and they disagreed. `iqc.repository` incremented
 * `inventory_item_packagings.stock` in place through an `onConflictDoUpdate` (twice, in two
 * copies of the same code), `grn.repository.cancel()` tried to undo it by casting
 * `details->>'quantity'` out of the event log, and a manual correction was an absolute
 * `PATCH { stock: N }` logged as `packaging_updated` — which that replay did not recognise, so
 * a corrected balance was reversed with a number that had never been the delta.
 *
 * Every caller now builds LEGS and hands them here.
 */

/**
 * Reasons whose legs must sum to zero, because nothing enters or leaves the building — the
 * material only changes place or quality state.
 *
 *   putaway      receiving bin -> storage bin
 *   iqc_release  quarantine -> available, same bin
 *   iqc_reject   quarantine -> rejected, usually a hold bin
 *   use_as_is    rejected -> available, the concession
 *   scrap        rejected -> scrapped
 *
 * Everything else is legitimately one-sided: a receipt and an opening balance create stock, an
 * issue consumes it, and an adjustment or a reversal mirrors whatever it is correcting.
 */
const BALANCED_REASONS = new Set<StockTransactionKind>([
  'putaway',
  'iqc_release',
  'iqc_reject',
  'use_as_is',
  'scrap',
  // NCR dispositions that keep the material: it changes quality state, it does not leave.
  'rework',
  'sorting',
]);
/*
 * `return_to_vendor` is DELIBERATELY not balanced. The goods physically leave the building, so
 * the posting is a single negative leg — requiring it to net to zero would force an invented
 * destination position for material we no longer hold.
 */

/** Adjustments carry no document, so the note is the only evidence they will ever have. */
const NOTE_REQUIRED_REASONS = new Set<StockTransactionKind>([
  'adjustment_gain',
  'adjustment_loss',
  'cycle_count',
  'use_as_is',
]);

/**
 * Kinds whose transaction row must carry `reason` — the database CHECK
 * `stock_transactions_reason_required_chk` refuses the three adjustments without it, and the
 * column's own contract asks it of a reversal. The note is already mandatory (or always supplied)
 * for these, so it is what fills the column; writing only `note` made every adjustment fail the
 * CHECK as a bare 500.
 */
const REASON_COLUMN_KINDS = new Set<StockTransactionKind>([
  'adjustment_gain',
  'adjustment_loss',
  'cycle_count',
  'grn_cancel_reversal',
]);

/**
 * A stable ordering for the rows a posting will lock.
 *
 * Two postings that touch the same two positions in opposite orders deadlock; sorting every
 * posting's legs by the same key means they queue instead. The key is the position grain, and
 * NULL sorts first consistently because it is stringified rather than compared as SQL NULL.
 */
/** How each adjustment reason reads at the head of the posting's note. */
const ADJUSTMENT_REASON_LABEL: Record<StockAdjustmentReason, string> = {
  count_mismatch: 'Count mismatch',
  damaged: 'Damaged in store',
  lost: 'Lost or missing',
  found: 'Found stock',
  data_entry_error: 'Data-entry error',
};

/**
 * The note kept on a manual posting: "Reason: note" when both are given, either alone otherwise.
 *
 * When the person at the shelf gives neither, `fallback` describes what happened instead. An
 * adjustment moves a balance against no document, so it must still say why: the service and the
 * `stock_transactions_reason_required_chk` CHECK both refuse one without a reason. A plain
 * description of the change keeps that record honest without making the floor type one.
 */
const adjustmentNote = (
  reason: StockAdjustmentReason | undefined,
  note: string | undefined,
  fallback: string,
): string => {
  const reasonLabel = reason ? ADJUSTMENT_REASON_LABEL[reason] : null;
  const text = note || null;
  if (reasonLabel && text) return `${reasonLabel}: ${text}`;
  return reasonLabel ?? text ?? fallback;
};

/**
 * Bins opening stock may be placed in. It is released material, so it belongs on a shelf: a
 * receiving bin is the put-away worklist, and a hold or scrap bin would put good stock among the
 * goods waiting on a quality decision.
 */
const OPENING_STOCK_REFUSED_PURPOSES = new Set(['receiving', 'quality_hold', 'scrap']);

const legLockKey = (leg: StockLeg) =>
  `${leg.materialId}|${leg.binId}|${leg.lotId ?? ''}|${leg.qualityState}`;

export const createStockService = (deps: {
  repo: StockRepository;
  /**
   * The client the repository was built on, so a caller-facing action can own its transaction.
   *
   * `DbClient.transaction` is RE-ENTRANT — "already inside a transaction: reuse the same
   * connection (no nested BEGIN)" — so a caller that is already in one (the IQC release, the GRN
   * cancellation) passes its `tx` here and the inner call simply joins it. That is what lets one
   * service serve both an endpoint and an in-transaction caller without two code paths.
   */
  db: DbClient;
  log?: Logger;
  /**
   * Whether a bin's category rule takes a part, asked before a putaway. Built on `db` when not
   * given, so the many in-transaction callers need not wire it.
   */
  binRules?: Pick<StorageRulesService, 'checkBinTakes'>;
}) => {
  const { repo, db, log } = deps;
  const binRules =
    deps.binRules ??
    createStorageRulesService({ repo: createStorageRulesRepository(db), db, log });

  /**
   * Validate one leg against the item's policy and the bin's conditions.
   *
   * This is where four settings that have been configured and read by nothing finally switch
   * on: `bins.allows_mixed_items`, whose own comment says "the rule itself is enforced on
   * put-away — the database cannot see what is already in the bin from here", and the three
   * environmental limits on `zones`.
   */
  const validateLeg = async (
    orgId: string,
    leg: StockLeg,
    kind: StockTransactionKind,
  ) => {
    if (!Number.isInteger(leg.quantity)) {
      throw createError(422, 'Stock quantities are whole numbers in the item base unit', {
        code: 'STOCK_QUANTITY_NOT_INTEGER',
      });
    }
    if (leg.quantity === 0) {
      throw createError(422, 'A stock movement cannot be zero', {
        code: 'STOCK_QUANTITY_ZERO',
      });
    }

    const item = await repo.findItemPolicy(orgId, leg.materialId);
    if (!item) {
      throw createError(404, 'Item not found', { code: 'ITEM_NOT_FOUND' });
    }
    if (!item.isStockable) {
      throw createError(422, `${item.name} is not a stockable item`, {
        code: 'ITEM_NOT_STOCKABLE',
      });
    }
    // A base unit that counts containers would make every figure depend on how the goods
    // happened to arrive: two reels of 5,000 is 10,000 pcs with packaging `reel`, not "2 reel".
    if (item.baseUomCategory === 'packaging') {
      throw createError(
        422,
        `${item.name} has a packaging unit as its base unit, so its quantities are not countable`,
        { code: 'ITEM_BASE_UOM_IS_PACKAGING' },
      );
    }

    // Lot discipline, taken from the item rather than from the caller: an item declared
    // lot-tracked must never acquire an untraceable pile, and an untracked one must not grow a
    // lot dimension that its history does not have.
    if (item.trackingMethod === 'lot' && !leg.lotId) {
      throw createError(422, `${item.name} is lot-tracked, so a lot is required`, {
        code: 'STOCK_LOT_REQUIRED',
      });
    }
    if (item.trackingMethod === 'none' && leg.lotId) {
      throw createError(422, `${item.name} is not lot-tracked`, {
        code: 'STOCK_LOT_NOT_ALLOWED',
      });
    }
    if (leg.lotId) {
      const lot = await repo.findLotById(orgId, leg.lotId);
      if (!lot) throw createError(404, 'Lot not found', { code: 'STOCK_LOT_NOT_FOUND' });
      if (lot.materialId !== leg.materialId) {
        throw createError(422, 'That lot belongs to a different item', {
          code: 'STOCK_LOT_ITEM_MISMATCH',
        });
      }
      // A blocked lot is a recall. Material may still leave (to be returned or scrapped) but
      // nothing may be added to it.
      if (lot.status === 'blocked' && leg.quantity > 0) {
        throw createError(409, 'That lot is blocked and cannot receive stock', {
          code: 'STOCK_LOT_BLOCKED',
        });
      }
    }

    const bin = await repo.findBinContext(orgId, leg.binId);
    if (!bin) throw createError(404, 'Bin not found', { code: 'BIN_NOT_FOUND' });
    if (bin.status !== 'active' && leg.quantity > 0) {
      throw createError(409, `Bin ${bin.binCode} is out of service`, {
        code: 'BIN_DISABLED',
      });
    }

    // Only placements are checked. Taking material OUT of a bin that breaks a rule is how the
    // rule gets fixed, so a removal is never refused on these grounds.
    if (leg.quantity > 0) {
      if (!bin.allowsMixedItems) {
        const others = await repo.countOtherItemsInBin(orgId, leg.binId, leg.materialId);
        if (others > 0) {
          throw createError(
            409,
            `Bin ${bin.binCode} already holds another item and is not a mixed bin`,
            { code: 'BIN_MIXED_ITEMS_NOT_ALLOWED' },
          );
        }
      }
      /*
       * A part is only protected if the AREA and the carrier both are — `containers.is_esd_safe`
       * is the other half, and joins this check when containers enter the grain.
       *
       * A put-away is the decision about where the part LIVES, so there an unknown zone is not
       * good enough: the shelf has to be positively ESD-protected. Every other posting (a receipt
       * at the dock, a move to the hold rack) still only refuses a zone known to be unprotected,
       * because those land in system bins that are routinely zoneless and refusing them would
       * stop the delivery rather than protect the part.
       */
      const esdRefused =
        bin.zoneIsEsdProtected === false ||
        (kind === 'putaway' && bin.zoneIsEsdProtected !== true);
      if (item.isEsdSensitive && esdRefused) {
        throw createError(
          409,
          `${item.name} is ESD-sensitive and bin ${bin.binCode} is not in an ESD-protected zone`,
          { code: 'BIN_NOT_ESD_PROTECTED' },
        );
      }
      // NULL on either side means unknown, and unknown is not a violation: most zones have no
      // measured band, and refusing on a missing number would block every put-away in a store
      // nobody has instrumented.
      const itemMin = numOrNull(item.minStorageTemperatureC);
      const itemMax = numOrNull(item.maxStorageTemperatureC);
      const zoneMin = numOrNull(bin.zoneMinTemperatureC);
      const zoneMax = numOrNull(bin.zoneMaxTemperatureC);
      if (itemMin !== null && zoneMin !== null && zoneMin < itemMin) {
        throw createError(
          409,
          `${item.name} must be stored at or above ${itemMin}°C; that zone reaches ${zoneMin}°C`,
          { code: 'BIN_TEMPERATURE_OUT_OF_RANGE' },
        );
      }
      if (itemMax !== null && zoneMax !== null && zoneMax > itemMax) {
        throw createError(
          409,
          `${item.name} must be stored at or below ${itemMax}°C; that zone reaches ${zoneMax}°C`,
          { code: 'BIN_TEMPERATURE_OUT_OF_RANGE' },
        );
      }
    }

    return bin;
  };

  /**
   * Post one transaction and its legs. Everything that changes a quantity comes through here.
   *
   * The caller supplies the DbClient this repository was built on, and is expected to have
   * opened a transaction — a posting that wrote its legs and then failed to update a position
   * would leave the ledger and the balance disagreeing, which is the single state this design
   * exists to prevent.
   */
  const postTransaction = async (input: PostStockInput): Promise<PostStockResult> => {
    const { orgId, reason, legs } = input;

    if (legs.length === 0) {
      throw createError(422, 'A stock transaction needs at least one movement', {
        code: 'STOCK_NO_LEGS',
      });
    }
    if (NOTE_REQUIRED_REASONS.has(reason) && !input.note?.trim()) {
      throw createError(422, 'A reason note is required for this kind of stock change', {
        code: 'STOCK_NOTE_REQUIRED',
      });
    }
    if (BALANCED_REASONS.has(reason)) {
      const net = legs.reduce((sum, l) => sum + l.quantity, 0);
      if (net !== 0) {
        throw createError(
          422,
          `A ${reason} moves stock and must balance; these legs net to ${net}`,
          { code: 'STOCK_LEGS_NOT_BALANCED' },
        );
      }
    }

    /**
     * Idempotency, checked before anything is written. It closes a live hole on the IQC path:
     * `approveTask` tests `task.status === 'approved'` in application code and then calls the
     * release, whose task UPDATE carries no status predicate — so two concurrent approvals both
     * pass the check and both post. Returning the existing transaction makes the second a
     * no-op instead of a double credit.
     */
    if (input.idempotencyKey) {
      const existing = await repo.findTransactionByIdempotencyKey(
        orgId,
        input.idempotencyKey,
      );
      if (existing) {
        log?.info(
          {
            orgId,
            kind: reason,
            idempotencyKey: input.idempotencyKey,
            transactionId: existing.id,
          },
          'stock posting skipped, already applied',
        );
        return {
          transactionId: existing.id,
          transactionNo: existing.transactionNo,
          posted: false,
        };
      }
    }

    // Validate every leg BEFORE writing anything, so a refusal never leaves half a posting.
    const binByLeg = new Map<StockLeg, Awaited<ReturnType<typeof validateLeg>>>();
    for (const leg of legs) {
      binByLeg.set(leg, await validateLeg(orgId, leg, reason));
    }

    const transactionNo = await allocateTaggedOrgCode(
      db,
      orgId,
      'stock_transaction',
      NO_SERIES,
      STOCK_TRANSACTION_CODE_HEAD,
    );
    const transaction = await repo.insertTransaction({
      orgId,
      transactionNo,
      kind: reason,
      sourceType: input.sourceKind ?? null,
      sourceId: input.sourceId ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      note: input.note ?? null,
      reason: REASON_COLUMN_KINDS.has(reason) ? input.note?.trim() || null : null,
      postedByMembershipId: input.membershipId ?? null,
    });
    const at = transaction.createdAt ?? new Date();

    // Deterministic order, or two postings touching the same pair of positions in opposite
    // orders would deadlock rather than queue.
    const ordered = [...legs].sort((a, b) => legLockKey(a).localeCompare(legLockKey(b)));

    const movements = [];
    for (const leg of ordered) {
      const bin = binByLeg.get(leg)!;
      // The upsert takes the row lock and returns the new balance in one statement, so there is
      // no window between reading a balance and writing it.
      const position = await repo
        .upsertPosition({
          orgId,
          materialId: leg.materialId,
          binId: leg.binId,
          warehouseId: bin.warehouseId,
          lotId: leg.lotId ?? null,
          materialPackagingId: leg.materialPackagingId ?? null,
          containerId: leg.containerId ?? null,
          qualityState: leg.qualityState,
          delta: leg.quantity,
          at,
        })
        .catch((err: unknown) => {
          /*
           * The pile is short. The column CHECK fires inside the upsert, before the balance
           * test below can run, so this is where a withdrawal from an empty or missing pile
           * lands — and without it the caller got a bare 500. The pile is the whole grain, so
           * the message names it: stock held on a reel is not in the "no form" pile.
           */
          if (!isInsufficientStockError(err)) throw err;
          throw createError(
            409,
            `Bin ${bin.binCode} does not hold ${-leg.quantity} of this item in that lot, ` +
              'packaging form and quality state.',
            { code: 'STOCK_INSUFFICIENT' },
          );
        });
      const balanceAfter = position.quantity;

      // A second line of defence, for a store without the column CHECK.
      if (balanceAfter < 0) {
        throw createError(
          409,
          `That would take bin ${bin.binCode} to ${balanceAfter}. Only ${balanceAfter - leg.quantity} is on hand.`,
          { code: 'STOCK_INSUFFICIENT' },
        );
      }

      movements.push({
        orgId,
        transactionId: transaction.id,
        // The leg names the pile it landed on, which is what reconciliation groups by.
        positionId: position.id,
        materialId: leg.materialId,
        // Grain copied as it was at this instant, so history reads without joining a mutable table.
        materialPackagingId: leg.materialPackagingId ?? null,
        containerId: leg.containerId ?? null,
        binId: leg.binId,
        warehouseId: bin.warehouseId,
        lotId: leg.lotId ?? null,
        qualityState: leg.qualityState,
        quantity: leg.quantity,
        balanceAfter,
        createdAt: at,
      });
    }

    await repo.insertMovements(movements);

    log?.info(
      {
        orgId,
        kind: reason,
        transactionId: transaction.id,
        transactionNo: transaction.transactionNo,
        legs: movements.length,
        sourceKind: input.sourceKind,
        sourceId: input.sourceId,
      },
      'stock posted',
    );

    return {
      transactionId: transaction.id,
      transactionNo: transaction.transactionNo,
      posted: true,
    };
  };

  /**
   * Find or create the lot a receipt belongs to.
   *
   * `lot_code` is ours, and it is derived from the supplier's and manufacturer's codes rather
   * than invented, so two packages of one batch resolve to ONE lot — which is the whole reason
   * this table is a row where `grn_lines` keeps the lot as a repeated column.
   *
   * OWNERSHIP IS DERIVED HERE, not passed in by the caller. Every caller already hands over the
   * `grnLineId`, and the receipt behind it is the authority on whether the goods were purchased
   * or free-issued — so reading it here means no call site can forget to, and none of them has
   * to learn what free issue is. A lot with no receipt (an opening balance, a production output)
   * is ours by definition.
   */
  const resolveLot = async (input: {
    orgId: string;
    materialId: string;
    /**
     * Our own name for the batch, for stock no supplier label describes (an opening balance).
     * Wins over both supplier-authored codes, which are then left empty rather than guessed.
     */
    lotCode?: string | null;
    supplierLotCode?: string | null;
    manufacturerLotCode?: string | null;
    dateCode?: string | null;
    manufacturedAt?: Date | null;
    expiresAt?: Date | null;
    receivedAt?: Date | null;
    supplierOrgId?: string | null;
    supplierName?: string | null;
    countryOfOrigin?: string | null;
    grnLineId?: string | null;
    iqcTaskId?: string | null;
    membershipId?: string | null;
  }): Promise<string> => {
    // Prefer the manufacturer's code: it is what a recall names, and it is the same string
    // across every distributor who resold that batch.
    const natural =
      input.lotCode?.trim() ||
      input.manufacturerLotCode?.trim() ||
      input.supplierLotCode?.trim() ||
      // No label at all — fall back to a per-receipt code so the material is still traceable to
      // the package it came in, rather than merging into an anonymous pile.
      (input.grnLineId ? `GRN-${input.grnLineId.slice(0, 8)}` : null);

    if (!natural) {
      throw createError(422, 'A lot code is required for this item', {
        code: 'STOCK_LOT_CODE_REQUIRED',
      });
    }

    const existing = await repo.findLotByCode(input.orgId, input.materialId, natural);
    if (existing) {
      // A batch whose earlier receipt was cancelled has no inspection; this one is it.
      if (!existing.iqcTaskId && input.iqcTaskId) {
        await repo.setLotTask(input.orgId, existing.id, input.iqcTaskId);
      }
      return existing.id;
    }

    /**
     * Material we are only HOLDING is recorded as such at the moment its lot is born, because
     * `lot_id` is part of the position grain — so getting it right here is what keeps the
     * customer's stock in its own rows for the rest of its life. Getting it wrong later means
     * rewriting positions, not editing a column.
     */
    const ownership = input.grnLineId
      ? await repo.findReceiptOwnership(input.orgId, input.grnLineId)
      : undefined;
    const isFreeIssue = ownership?.kind === 'free_issue';
    if (isFreeIssue) {
      log?.info(
        {
          orgId: input.orgId,
          materialId: input.materialId,
          lotCode: natural,
          ownerOrgId: ownership?.ownerOrgId,
          ownerProjectId: ownership?.ownerProjectId,
        },
        'lot is customer free-issue material; recording the owner on the batch',
      );
    }

    const created = await repo.insertLot({
      orgId: input.orgId,
      materialId: input.materialId,
      lotCode: natural,
      // The normalised copy carries the uniqueness, so two spellings of one supplier's
      // batch code cannot become two lots. Same idiom as `material_code_key`.
      lotCodeKey: natural.trim().toLowerCase(),
      supplierLotCode: input.supplierLotCode ?? null,
      manufacturerLotCode: input.manufacturerLotCode ?? null,
      dateCode: input.dateCode ?? null,
      manufacturingDate: input.manufacturedAt ?? null,
      expiryDate: input.expiresAt ?? null,
      receivedDate: input.receivedAt ?? null,
      // Both columns are never set at once — the CHECK enforces it — because a supplier is
      // either on the platform or is a name on a challan, not both.
      supplierOrgId: input.supplierOrgId ?? null,
      supplierName: input.supplierOrgId ? null : (input.supplierName ?? null),
      countryOfOrigin: input.countryOfOrigin ?? null,
      sourceGrnLineId: input.grnLineId ?? null,
      iqcTaskId: input.iqcTaskId ?? null,
      // Only a free issue carries owner columns. On our own stock they would be noise, and the
      // CHECK deliberately leaves `purchase` rows unconstrained rather than merely optional.
      kind: isFreeIssue ? 'free_issue' : 'purchase',
      ownerOrgId: isFreeIssue ? (ownership?.ownerOrgId ?? null) : null,
      ownerProjectId: isFreeIssue ? (ownership?.ownerProjectId ?? null) : null,
      createdByMembershipId: input.membershipId ?? null,
    });
    return created.id;
  };

  /**
   * The bin a warehouse receives into, or the hold bin rejected material goes to.
   *
   * Refuses rather than inventing one: `stock_positions.bin_id` is NOT NULL, so a warehouse
   * whose system bins were never created cannot accept a delivery, and that is a provisioning
   * bug to fix rather than something to paper over by picking an arbitrary shelf.
   */
  const resolveSystemBin = async (
    orgId: string,
    warehouseId: string,
    purpose: 'receiving' | 'quality_hold' | 'storage' | 'staging' | 'scrap',
  ): Promise<string> => {
    const bin = await repo.findSystemBin(orgId, warehouseId, purpose);
    if (!bin) {
      throw createError(
        422,
        `That warehouse has no ${purpose.replace('_', ' ')} bin. Create the warehouse's system bins first.`,
        { code: 'SYSTEM_BIN_MISSING' },
      );
    }
    return bin.id;
  };

  /**
   * Undo every posting made against a set of source documents, as a NEW transaction whose legs
   * are the originals negated. Nothing is updated and nothing is deleted.
   *
   * IT REFUSES RATHER THAN GOING NEGATIVE, and that refusal is the honest behaviour rather than
   * a special case: if some of the material has already been issued, the reversing leg takes its
   * position below zero and `postTransaction` throws STOCK_INSUFFICIENT, rolling the whole
   * cancellation back. A GRN whose goods are half-consumed cannot be un-received, and the
   * alternative — reversing what is left and quietly ignoring the rest — is how a balance ends
   * up describing material nobody can find.
   */
  const reverseForSources = async (input: {
    orgId: string;
    sourceKind: 'grn_line' | 'iqc_task' | 'project' | 'cycle_count';
    sourceIds: string[];
    reason: 'grn_cancel_reversal';
    note?: string | null;
    membershipId?: string | null;
    idempotencyKey?: string | null;
  }): Promise<PostStockResult | null> => {
    const legs = await repo.listMovementsForSources(
      input.orgId,
      input.sourceKind,
      input.sourceIds,
    );
    if (legs.length === 0) return null;

    return postTransaction({
      orgId: input.orgId,
      reason: input.reason,
      sourceKind: input.sourceKind,
      // The reversal points at the same documents it undoes, so the pair reads as one story.
      sourceId: input.sourceIds[0] ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      note: input.note ?? null,
      membershipId: input.membershipId ?? null,
      legs: legs.map((l) => ({
        materialId: l.materialId,
        binId: l.binId,
        lotId: l.lotId,
        qualityState: l.qualityState,
        quantity: -l.quantity,
      })),
    });
  };

  // --- Caller-facing actions ------------------------------------------------

  /** What is waiting in a receiving bin — the put-away worklist. */
  /**
   * Derived from the Zod schema rather than re-declared, for the same reason `listPositions` is: a
   * hand-written copy silently drops any filter added to the schema but not to the copy, and the
   * request still carries it, so nothing fails — the filter is just ignored.
   */
  const listPendingPutaway = async (
    orgId: string,
    query: Partial<ListPendingPutawayQuery>,
  ): Promise<PendingPutawayList> => {
    const rows = await repo.listPendingPutaway(orgId, query);
    return { pending: rows.map(toPendingPutaway) };
  };

  /**
   * The query type is DERIVED from the Zod schema rather than being a hand-written copy of the
   * same shape. A re-declared shape silently drops any filter added to the schema but not to the
   * copy — the request still carries it, the repository still accepts it, and nothing fails: the
   * filter is just quietly ignored. Deriving makes that a compile error instead.
   *
   * `Partial` because internal callers set the one or two filters they mean, where a request has
   * been through `.transform()` and always carries `includeEmpty`.
   */
  const listMovements = async (
    orgId: string,
    query: { materialId: string; limit: number; offset: number },
  ) => {
    const { rows, total } = await repo.listMovements(orgId, query.materialId, {
      limit: query.limit,
      offset: query.offset,
    });
    return {
      movements: rows.map(toStockMovement),
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  const listPositions = async (
    orgId: string,
    query: Partial<ListPositionsQuery>,
  ): Promise<StockPositionList> => {
    const rows = await repo.listPositions(orgId, query);
    return { positions: rows.map(toStockPosition) };
  };

  /**
   * Move received material out of a receiving bin and onto a shelf.
   *
   * ONE TRANSACTION, however many destinations. A split across bins is normal — 5,000 pieces do
   * not fit one slot — and posting them together is what makes the refusal meaningful: if the
   * third placement breaks a zone's humidity limit, the first two are rolled back rather than
   * leaving part of a reel somewhere it should not be.
   *
   * The legs net to zero by construction: one negative from the source bin per placement, one
   * matching positive into the destination. `postTransaction` asserts that for a `putaway`.
   */
  const putaway = async (
    orgId: string,
    input: {
      materialId: string;
      lotId?: string | null;
      fromBinId: string;
      placements: { toBinId: string; quantity: number }[];
      note?: string;
      // The person chose a bin whose category rule does not take this part, knowingly.
      allowCategoryMismatch?: boolean;
    },
    membershipId: string,
  ): Promise<PutawayResult> => {
    const lotId = input.lotId ?? null;

    /*
     * A bin whose category rule does not take this part is refused unless the caller says the
     * person chose it knowingly. Checked before anything posts, and per destination: a split
     * across a matching and a mismatching bin is one decision, refused as a whole.
     */
    if (!input.allowCategoryMismatch) {
      for (const toBinId of new Set(input.placements.map((p) => p.toBinId))) {
        const check = await binRules.checkBinTakes(orgId, toBinId, input.materialId);
        if (!check.fits) {
          throw createError(
            409,
            `${check.binCode} is set for ${check.takes.join(', ')}, not ${check.categoryCode}`,
            {
              code: 'BIN_CATEGORY_MISMATCH',
              details: {
                binId: toBinId,
                binCode: check.binCode,
                categoryCode: check.categoryCode,
                takes: check.takes,
              },
            },
          );
        }
      }
    }

    /*
     * The posting runs on the TRANSACTION's client, through a service built on it. The callback
     * used to ignore `tx` and call the outer `postTransaction`, whose repository is bound to the
     * request's plain pool client — so every leg committed on its own. A put-away whose second
     * leg failed (an empty source pile trips the non-negative CHECK) had already credited the
     * destination, leaving a position with no movement behind it: the one state this ledger
     * exists to prevent.
     */
    const result = await db.transaction(async (tx) => {
      const inTx = createStockService({ repo: createStockRepository(tx), db: tx, log });
      const legs = input.placements.flatMap((p) => [
        {
          materialId: input.materialId,
          binId: input.fromBinId,
          lotId,
          qualityState: 'available' as QualityState,
          quantity: -p.quantity,
        },
        {
          materialId: input.materialId,
          binId: p.toBinId,
          lotId,
          qualityState: 'available' as QualityState,
          quantity: p.quantity,
        },
      ]);

      return inTx.postTransaction({
        orgId,
        reason: 'putaway',
        // No source document: a put-away is an operator's decision about where material lives,
        // not something a paper trail asked for. `manual` says so explicitly rather than leaving
        // the source null and ambiguous.
        sourceKind: 'manual',
        sourceId: null,
        note: input.note ?? null,
        membershipId,
        legs,
      });
    });

    // Read the affected positions back so the screen can show where the material now is without
    // a second round trip and without guessing at the arithmetic.
    const positions = await repo.listPositions(orgId, {
      materialId: input.materialId,
      lotId: lotId ?? undefined,
    });

    return {
      transactionId: result.transactionId,
      transactionNo: result.transactionNo,
      posted: result.posted,
      positions: positions.map(toStockPosition),
    };
  };

  /**
   * Correct one position to a physical count.
   *
   * Only the QUANTITY changes. The quality state, bin and lot are the position's own, so an
   * adjustment can never turn rejected material into available stock or move it to another
   * shelf — those have their own postings (the NCR decision, put-away) with their own evidence.
   *
   * The position is locked before its balance is compared, and the difference is posted inside
   * the same transaction, so a movement landing between the read and the write cannot be undone
   * by a delta computed against the old figure.
   */
  const adjust = async (
    orgId: string,
    input: AdjustStockInput,
    membershipId: string,
  ): Promise<StockAdjustmentResult> => {
    const { result, position } = await db.transaction(async (tx) => {
      const txRepo = createStockRepository(tx);
      const inTx = createStockService({ repo: txRepo, db: tx, log });

      const position = await txRepo.lockPositionById(orgId, input.positionId);
      if (!position) {
        throw createError(404, 'Stock position not found', {
          code: 'STOCK_POSITION_NOT_FOUND',
        });
      }
      if (position.quantity !== input.systemQuantity) {
        throw createError(
          409,
          `This stock has changed to ${position.quantity} since it was opened. Refresh and count again.`,
          { code: 'STOCK_POSITION_CHANGED' },
        );
      }

      const delta = input.countedQuantity - position.quantity;
      const result = await inTx.postTransaction({
        orgId,
        reason: delta > 0 ? 'adjustment_gain' : 'adjustment_loss',
        // No document stands behind a count, so the source is declared rather than left null.
        sourceKind: 'manual',
        sourceId: null,
        note: adjustmentNote(
          input.reason,
          input.note,
          `Counted ${input.countedQuantity}, system showed ${position.quantity}`,
        ),
        membershipId,
        legs: [
          {
            materialId: position.materialId,
            materialPackagingId: position.materialPackagingId,
            containerId: position.containerId,
            binId: position.binId,
            lotId: position.lotId,
            qualityState: position.qualityState,
            quantity: delta,
          },
        ],
      });
      return { result, position };
    });

    log?.info(
      {
        orgId,
        positionId: input.positionId,
        reason: input.reason,
        from: input.systemQuantity,
        to: input.countedQuantity,
        transactionId: result.transactionId,
      },
      'stock adjusted',
    );

    // Read back with empties included: a count of zero leaves the row at zero, and the screen
    // still needs it to show what happened.
    const rows = await repo.listPositions(orgId, {
      materialId: position.materialId,
      binId: position.binId,
      lotId: position.lotId ?? undefined,
      qualityState: position.qualityState,
      includeEmpty: true,
    });
    const adjusted = rows.find((row) => row.id === position.id);
    if (!adjusted) {
      throw createError(500, 'The adjusted position could not be read back');
    }

    return {
      transactionId: result.transactionId,
      transactionNo: result.transactionNo,
      posted: result.posted,
      position: toStockPosition(adjusted),
    };
  };

  /**
   * The legs for stock put on the books by hand: available, on the storage bins named, each line
   * in its own lot or the day's catch-all one.
   *
   * Shared by the opening balance and by stock added later, so the two cannot disagree about
   * which bins are allowed or how an unlabelled pile is named.
   */
  const manualLegs = async (input: {
    orgId: string;
    materialId: string;
    lines: OpeningStockInput['lines'];
    membershipId: string;
    /** Names the batch for a line with no lot code: `OPEN` for an opening, `ADD` after it. */
    lotPrefix: string;
  }): Promise<StockLeg[]> => {
    const { orgId, materialId } = input;

    const item = await repo.findItemPolicy(orgId, materialId);
    if (!item) throw createError(404, 'Item not found', { code: 'ITEM_NOT_FOUND' });

    // Named after the day it was keyed in, so every unlabelled pile keyed that day shares a batch
    // rather than each line inventing its own.
    const fallbackLotCode = `${input.lotPrefix}-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}`;

    const legs: StockLeg[] = [];
    for (const line of input.lines) {
      const bin = await repo.findBinContext(orgId, line.binId);
      if (!bin) throw createError(404, 'Bin not found', { code: 'BIN_NOT_FOUND' });
      if (bin.purpose && OPENING_STOCK_REFUSED_PURPOSES.has(bin.purpose)) {
        throw createError(
          422,
          `Bin ${bin.binCode} is a ${bin.purpose.replace('_', ' ')} bin. Stock added by hand goes on a storage bin.`,
          { code: 'OPENING_STOCK_BIN_NOT_STORAGE' },
        );
      }

      if (item.trackingMethod === 'none' && line.lotCode) {
        throw createError(422, `${item.name} is not lot-tracked`, {
          code: 'STOCK_LOT_NOT_ALLOWED',
        });
      }
      const lotId =
        item.trackingMethod === 'none'
          ? null
          : await resolveLot({
              orgId,
              materialId,
              lotCode: line.lotCode ?? fallbackLotCode,
              receivedAt: line.receivedAt ? new Date(line.receivedAt) : null,
              membershipId: input.membershipId,
            });

      legs.push({
        materialId,
        binId: line.binId,
        lotId,
        // Stock already on the shelves, with no delivery to inspect.
        qualityState: 'available',
        quantity: line.quantity,
      });
    }
    return legs;
  };

  /**
   * Book the stock a part already holds when it is first listed, as available material on the
   * shelves named.
   *
   * Runs on the caller's client so it can share a transaction with the part's own creation: a
   * part saved without the stock its creator typed in would read as "out of stock" with nothing
   * to say why.
   *
   * Keyed once per part, so a retried create cannot book the same opening balance twice; stock
   * found later is added as a gain, not a second opening.
   */
  const postOpeningStock = async (input: {
    orgId: string;
    materialId: string;
    // The note is optional here because add-stock may post a part's first stock without one.
    openingStock: Omit<OpeningStockInput, 'note'> & { note: string | null };
    membershipId: string;
  }): Promise<PostStockResult> => {
    const legs = await manualLegs({
      orgId: input.orgId,
      materialId: input.materialId,
      lines: input.openingStock.lines,
      membershipId: input.membershipId,
      lotPrefix: 'OPEN',
    });
    return postTransaction({
      orgId: input.orgId,
      reason: 'opening_balance',
      sourceKind: 'manual',
      sourceId: null,
      idempotencyKey: `opening-balance:${input.materialId}`,
      note: input.openingStock.note,
      membershipId: input.membershipId,
      legs,
    });
  };

  /**
   * Put stock of an existing part on any storage bin by hand: material found, or a part whose
   * stock was never booked.
   *
   * A part with no history at all gets its OPENING balance this way, so the ledger still starts
   * with one; after that it is an `adjustment_gain`, carrying the reason and note an adjustment
   * needs. Either way it is one transaction, so a refused bin on the third line adds nothing.
   */
  const addStock = async (
    orgId: string,
    input: AddStockInput,
    membershipId: string,
  ): Promise<StockAddResult> => {
    const note = adjustmentNote(input.reason, input.note, 'Added by hand');

    const result = await db.transaction(async (tx) => {
      const txRepo = createStockRepository(tx);
      const inTx = createStockService({ repo: txRepo, db: tx, log });

      if (!(await txRepo.hasAnyMovement(orgId, input.materialId))) {
        return inTx.postOpeningStock({
          orgId,
          materialId: input.materialId,
          openingStock: { lines: input.lines, note },
          membershipId,
        });
      }

      const legs = await inTx.manualLegs({
        orgId,
        materialId: input.materialId,
        lines: input.lines,
        membershipId,
        lotPrefix: 'ADD',
      });
      return inTx.postTransaction({
        orgId,
        reason: 'adjustment_gain',
        sourceKind: 'manual',
        sourceId: null,
        note,
        membershipId,
        legs,
      });
    });

    log?.info(
      {
        orgId,
        materialId: input.materialId,
        lines: input.lines.length,
        reason: input.reason,
        transactionId: result.transactionId,
      },
      'stock added by hand',
    );

    const positions = await repo.listPositions(orgId, { materialId: input.materialId });
    return {
      transactionId: result.transactionId,
      transactionNo: result.transactionNo,
      posted: result.posted,
      positions: positions.map(toStockPosition),
    };
  };

  return {
    postTransaction,
    reverseForSources,
    listPendingPutaway,
    listMovements,
    listPositions,
    putaway,
    adjust,
    addStock,
    manualLegs,
    postOpeningStock,
    resolveLot,
    resolveSystemBin,
    listBinsForPurpose: repo.listBinsForPurpose,
    onHandForItem: repo.sumOnHand,
    onHandForItems: repo.sumOnHandForItems,
    listPositionsForItem: repo.listPositionsForItem,
    listOpenLots: repo.listOpenLots,
    hasAnyMovement: repo.hasAnyMovement,
  };
};

export type StockService = ReturnType<typeof createStockService>;

/** `numeric` comes back as a string; NULL and an unparseable value are both "unknown". */
const numOrNull = (v: string | null): number | null => {
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
