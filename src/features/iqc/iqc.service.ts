import type { InwardLineCategoriesService } from '../inward/inward.line-categories.service.js';
import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import { createIqcRepository } from './iqc.repository.js';
import type { IqcTaskWithDetails } from './iqc.repository.js';
import { createStockRepository } from '../stock/stock.repository.js';
import { createStockService } from '../stock/stock.service.js';
import type { StockService } from '../stock/stock.service.js';
import {
  toAqlPlanDto,
  toChecklistDto,
  toIqcAuditLogDto,
  toIqcSettingsDto,
  toIqcTaskDto,
  toIqcTaskListItemDto,
} from './iqc.dto.js';
import type { AqlBracket, ChecklistItem, MaterialKind } from './iqc.types.js';
import type { IqcAqlPlanRow, IqcChecklistRow, IqcTaskRow } from '../../db/schema/iqc.js';
import type { IqcRepository } from './iqc.repository.js';
import type {
  ApproveTaskInput,
  AqlPlanListResponse,
  AqlPlanResponse,
  AssignTaskInput,
  ChecklistListResponse,
  ChecklistResponse,
  CreateAqlPlanInput,
  CreateChecklistInput,
  IqcAuditLogListResponse,
  IqcSettingsResponse,
  IqcTaskListResponse,
  IqcTaskResponse,
  IqcTasksSummaryResponse,
  IqcTaskTimelineResponse,
  IqcTimelineItem,
  ListChecklistsQuery,
  ListIqcAuditLogsQuery,
  ListIqcTasksQuery,
  PutAwayTaskInput,
  RejectTaskInput,
  RequestReinspectionInput,
  SamplingResolutionResponse,
  SubmitInspectionInput,
  UpdateAqlPlanInput,
  UpdateChecklistInput,
  UpdateIqcSettingsInput,
  UpdateTaskSampleInput,
} from './iqc.schema.js';

const validateBrackets = (brackets: AqlBracket[]): void => {
  const sorted = [...brackets].sort((a, b) => a.min - b.min);

  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i]!;
    if (r.max < r.min) {
      throw createError(
        422,
        `Bracket ${r.code}: Maximum lot size (${r.max}) cannot be less than minimum (${r.min})`,
        { code: 'INVALID_AQL_BRACKET' },
      );
    }
    // No "sample <= min lot" rule: the standard's arrows call for a sample larger than a small
    // lot, which means inspect every unit, and task generation already caps it at the lot size.
    if (r.cRe <= r.cAc || r.mRe <= r.mAc || r.nRe <= r.nAc) {
      throw createError(
        422,
        `Bracket ${r.code}: Reject number (Re) must be strictly greater than Accept number (Ac)`,
        { code: 'INVALID_AQL_BRACKET' },
      );
    }

    if (i > 0) {
      const prev = sorted[i - 1]!;
      if (r.min <= prev.max) {
        throw createError(
          422,
          `Bracket ${r.code} (${r.min}–${r.max}) overlaps with bracket ${prev.code} (${prev.min}–${prev.max})`,
          { code: 'OVERLAPPING_AQL_BRACKETS' },
        );
      }
    }
  }
};

/**
 * How many pieces of evidence a recorded result carries.
 *
 * Counts every shape a client may have sent: the `photos` / `attachments` arrays this app writes,
 * and the flat `photoUrl` / `documentId` / `attachment` fields the schema still accepts from
 * older callers. Shared so the per-defect rule and the inspection-wide backstop cannot disagree
 * about what counts as a photo.
 */
const evidenceCount = (row: {
  photos?: unknown[] | null;
  attachments?: unknown[] | null;
  photoUrl?: string | null;
  documentId?: string | null;
  attachment?: { documentId?: string | null } | null;
}): number =>
  (row.photos?.length ?? 0) +
  (row.attachments?.length ?? 0) +
  (row.photoUrl?.trim() ? 1 : 0) +
  (row.documentId ? 1 : 0) +
  (row.attachment?.documentId ? 1 : 0);

/** The quantity a task judges: what the GRN accepted at the count, or all of it if unjudged. */
const lotQtyOf = (task: IqcTaskWithDetails): number =>
  task.acceptedQty ?? task.receivedQty;

/**
 * How many failed samples the task's AQL plan allows, or null where no sampling rule applies.
 *
 * Read from the plan's bracket for the lot size — the same bracket task generation sized the
 * sample from. `failedQty` is one figure across every severity, so it is held to the MAJOR
 * acceptance number: the plan's main criterion, and stricter than minor.
 */
const sampleAcceptanceNumber = (task: IqcTaskWithDetails): number | null => {
  if (task.inspectionMethod === '100_percent') return null;
  const brackets = Array.isArray(task.aqlPlanBrackets)
    ? (task.aqlPlanBrackets as AqlBracket[])
    : [];
  if (brackets.length === 0) return null;
  const lotQty = lotQtyOf(task);
  const bracket =
    brackets.find((b) => lotQty >= b.min && lotQty <= b.max) ??
    brackets[brackets.length - 1];
  return bracket ? bracket.mAc : null;
};

/** The codes that mean "this receipt has nowhere in the building to land yet". */
const isUnplacedReceipt = (err: unknown): boolean => {
  const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
  return code === 'INWARD_WAREHOUSE_REQUIRED' || code === 'SYSTEM_BIN_MISSING';
};

export const createIqcService = (deps: {
  repo: IqcRepository;
  /** Request-scoped where there is one, so a late receipt is traceable to the call that made it. */
  log?: Logger;
  /**
   * The request-scoped client, so the service can open the transaction a release needs. The
   * repository cannot own it: releasing stock spans the task, the GRN line and the stock ledger,
   * and the posting path belongs to the stock SERVICE — a repository reaching for a service
   * would invert the layering this file's header describes.
   */
  db: DbClient;
  // The category the inspected part is, or will be, filed under, read through its receipt line.
  lineCategories?: Pick<InwardLineCategoriesService, 'forLineIds'>;
}) => {
  const { repo, db, log, lineCategories } = deps;

  /**
   * The lot a task's stock is booked under.
   *
   * The lot already holding this task's quarantine stock wins over a fresh lookup by code. The
   * code is re-derived from the GRN line on every call, and a receipt booked under the supplier's
   * code would otherwise be released from a manufacturer-coded lot holding nothing, which the
   * ledger refuses as STOCK_INSUFFICIENT. Only a task with nothing booked yet resolves by code.
   */
  const lotOfTask = async (
    stock: StockService,
    orgId: string,
    itemId: string,
    task: IqcTaskWithDetails,
    membershipId: string,
  ): Promise<string> => {
    const { positions } = await stock.listPositions(orgId, {
      iqcTaskId: task.id,
      materialId: itemId,
      qualityState: 'quarantine',
    });
    const heldLotId = positions.find((position) => position.lotId)?.lotId;
    if (heldLotId) return heldLotId;

    return stock.resolveLot({
      orgId,
      materialId: itemId,
      supplierLotCode: task.lotNumber,
      manufacturerLotCode: task.manufacturerLotCode,
      manufacturedAt: task.manufacturingDate ?? null,
      expiresAt: task.expiryDate ?? null,
      supplierName: task.vendorName,
      grnLineId: task.grnLineId,
      iqcTaskId: task.id,
      membershipId,
    });
  };

  /**
   * Release an inspected lot: record the verdict and move the stock it judged, in ONE transaction.
   *
   * THE RELEASE IS A MOVE, not a credit. The material was already posted at the GRN into the
   * warehouse's receiving bin at `quarantine`; passing moves it to `available`, failing moves it
   * to `rejected` in the hold bin. Both are balanced pairs of legs, because nothing enters or
   * leaves the building at the moment somebody makes a decision about it.
   *
   * What this replaced incremented `inventory_item_packagings.stock` in place, inventing a price
   * row to carry a stock number, and did it from inside the repository.
   */
  const releaseTask = async (
    orgId: string,
    taskId: string,
    task: IqcTaskWithDetails,
    patch: {
      status: string;
      qualityHold: boolean;
      managerApprovedByMembershipId?: string | null;
      managerApprovedAt?: Date | null;
      managerNotes?: string | null;
    },
    membershipId: string,
    /**
     * Where to land the stock when the receipt does not say. Used only as a fallback — the
     * inward wins if it names one, because its other lines have already landed there.
     */
    fallbackWarehouseId?: string,
  ): Promise<IqcTaskRow | null> => {
    /**
     * How much of the LOT the sample's verdict releases.
     *
     * A 100% inspection releases exactly what passed. A sampled inspection judges the whole lot
     * from a sample, so everything not found defective is released — which is the point of
     * sampling and why `passedQty` (a sample figure) is not the released quantity.
     */
    const lotQty = task.acceptedQty ?? task.receivedQty;
    const releasedQty =
      task.inspectionMethod === '100_percent'
        ? task.passedQty
        : Math.max(0, lotQty - task.failedQty);

    return db.transaction(async (tx) => {
      const txRepo = createIqcRepository(tx);
      const stock = createStockService({ repo: createStockRepository(tx), db: tx });

      // Failed units an NCR closed before this verdict has already disposed of, straight from
      // quarantine. Rejecting them again would move stock that is no longer there.
      const { settledQty } = await txRepo.findNcrHoldForTask(orgId, taskId);
      const failedToReject = Math.max(0, task.failedQty - settledQty);

      if (releasedQty > 0 || failedToReject > 0) {
        try {
          const { itemId, warehouseId } = await txRepo.resolveArrivalContext(
            orgId,
            task,
            membershipId,
            tx,
            fallbackWarehouseId,
          );
          const receivingBinId = await stock.resolveSystemBin(
            orgId,
            warehouseId,
            'receiving',
          );
          const lotId = await lotOfTask(stock, orgId, itemId, task, membershipId);

          /**
           * THE RECEIPT MUST EXIST BEFORE IT CAN BE RELEASED.
           *
           * Stock begins at the GRN: material posts into the receiving bin at `quarantine`, and
           * this release is a MOVE out of it. Where the receipt was never posted — every GRN issued
           * before the ledger existed, and any path that has not been rewired yet — there is
           * nothing in quarantine to move, and the release would drive the position negative.
           *
           * So the receipt is posted first, for what the GRN line actually recorded as received.
           * That is not a fudge: the goods WERE received, and the ledger simply had nowhere to say
           * so. Recording it late is honest; releasing material the ledger never received is not.
           *
           * Idempotent on the GRN line, so a second inspection against the same line finds the
           * receipt already posted and adds nothing.
           */
          const onHandInQuarantine = (
            await stock.listPositions(orgId, {
              iqcTaskId: task.id,
              qualityState: 'quarantine',
            })
          ).positions.reduce((sum, p) => sum + p.quantity, 0);

          const shortfall = releasedQty + failedToReject - onHandInQuarantine;
          if (shortfall > 0) {
            log?.warn(
              { orgId, taskId: task.id, grnLineId: task.grnLineId, shortfall },
              'receipt was never posted for this GRN line; posting it before the release',
            );
            await stock.postTransaction({
              orgId,
              reason: 'grn_receipt',
              sourceKind: 'grn_line',
              sourceId: task.grnLineId,
              idempotencyKey: `grn-receipt:${task.grnLineId}`,
              membershipId,
              legs: [
                {
                  materialId: itemId,
                  binId: receivingBinId,
                  lotId,
                  qualityState: 'quarantine',
                  quantity: shortfall,
                },
              ],
            });
          }

          if (releasedQty > 0) {
            await stock.postTransaction({
              orgId,
              reason: 'iqc_release',
              sourceKind: 'iqc_task',
              sourceId: task.id,
              // Derived from the INTENT, so a retry or a double-clicked approval resolves to the
              // same key and posts once. This closes the window where the caller checks the task
              // status in application code while the UPDATE carries no predicate.
              idempotencyKey: `iqc-release:${task.id}`,
              membershipId,
              legs: [
                {
                  materialId: itemId,
                  binId: receivingBinId,
                  lotId,
                  qualityState: 'quarantine',
                  quantity: -releasedQty,
                },
                {
                  materialId: itemId,
                  binId: receivingBinId,
                  lotId,
                  qualityState: 'available',
                  quantity: releasedQty,
                },
              ],
            });
          }

          if (failedToReject > 0) {
            // Rejected material becomes its own POSITION rather than a deduction: it keeps a bin
            // and a quantity, so an NCR has something to point at and a concession something to
            // move. Falls back to the receiving bin where a warehouse has no hold bin yet.
            const holdBinId = await stock
              .resolveSystemBin(orgId, warehouseId, 'quality_hold')
              .catch(() => receivingBinId);

            await stock.postTransaction({
              orgId,
              reason: 'iqc_reject',
              sourceKind: 'iqc_task',
              sourceId: task.id,
              idempotencyKey: `iqc-reject:${task.id}`,
              membershipId,
              legs: [
                {
                  materialId: itemId,
                  binId: receivingBinId,
                  lotId,
                  qualityState: 'quarantine',
                  quantity: -failedToReject,
                },
                {
                  materialId: itemId,
                  binId: holdBinId,
                  lotId,
                  qualityState: 'rejected',
                  quantity: failedToReject,
                },
              ],
            });
          }
        } catch (err) {
          // No building, or a building with no receiving bin. The verdict still stands;
          // put-away places the passed quantity once a bin is chosen.
          const code =
            err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
          if (code !== 'INWARD_WAREHOUSE_REQUIRED' && code !== 'SYSTEM_BIN_MISSING')
            throw err;
          log?.warn(
            { orgId, taskId: task.id, code },
            'approved without posting stock; put-away will place the passed quantity',
          );
        }
      }

      return txRepo.applyReleaseToTask(
        orgId,
        taskId,
        patch,
        {
          grnLineId: task.grnLineId,
          acceptedQty: releasedQty,
          rejectedQty: (task.rejectedQty ?? 0) + task.failedQty,
        },
        tx,
      );
    });
  };

  /**
   * Where a task's lot sits before anyone has judged it: the receiving bin of the receipt's
   * warehouse, in the lot the GRN line names. Everything is resolved on the caller's transaction.
   *
   * Null when the receipt has no warehouse yet, or the warehouse has no receiving bin. That is a
   * gap to report, not a reason to fail the action around it: the receipt is posted late, at
   * approval or put-away, once somebody names a building.
   */
  const arrivalOf = async (
    tx: DbClient,
    orgId: string,
    task: IqcTaskWithDetails,
    membershipId: string,
    fallbackWarehouseId?: string,
  ) => {
    const stock = createStockService({ repo: createStockRepository(tx), db: tx, log });
    try {
      const { itemId, warehouseId } = await createIqcRepository(tx).resolveArrivalContext(
        orgId,
        task,
        membershipId,
        tx,
        fallbackWarehouseId,
      );
      const receivingBinId = await stock.resolveSystemBin(
        orgId,
        warehouseId,
        'receiving',
      );
      const lotId = await lotOfTask(stock, orgId, itemId, task, membershipId);
      return { stock, itemId, warehouseId, receivingBinId, lotId };
    } catch (err) {
      if (!isUnplacedReceipt(err)) throw err;
      log?.warn(
        { orgId, taskId: task.id, grnLineId: task.grnLineId },
        'receipt has no warehouse or receiving bin; stock not posted yet',
      );
      return null;
    }
  };

  /**
   * Post one task's lot into the receiving bin at `quarantine`. Idempotent on the GRN line, so a
   * receipt that already exists adds nothing. False when there is still nowhere to put it.
   */
  const postReceipt = async (
    tx: DbClient,
    orgId: string,
    task: IqcTaskWithDetails,
    lotQty: number,
    membershipId: string,
    fallbackWarehouseId?: string,
  ): Promise<boolean> => {
    const arrival = await arrivalOf(tx, orgId, task, membershipId, fallbackWarehouseId);
    if (!arrival) return false;
    await arrival.stock.postTransaction({
      orgId,
      reason: 'grn_receipt',
      sourceKind: 'grn_line',
      sourceId: task.grnLineId,
      idempotencyKey: `grn-receipt:${task.grnLineId}`,
      membershipId,
      legs: [
        {
          materialId: arrival.itemId,
          binId: arrival.receivingBinId,
          lotId: arrival.lotId,
          qualityState: 'quarantine',
          quantity: lotQty,
        },
      ],
    });
    return true;
  };

  /**
   * Book one inspection's lot into quarantine when its GRN could not, because the receipt had no
   * warehouse then. `warehouseId` is used only when the receipt still names none, and is saved on
   * it, exactly as approval does. Refuses with WAREHOUSE_REQUIRED rather than posting nothing.
   */
  const bookReceiptForTask = async (
    orgId: string,
    taskId: string,
    membershipId: string,
    warehouseId?: string,
  ): Promise<void> => {
    const task = await repo.findTaskById(orgId, taskId);
    if (!task)
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    const lotQty = lotQtyOf(task);
    if (lotQty <= 0) return;

    const posted = await db.transaction((tx) =>
      postReceipt(tx, orgId, task, lotQty, membershipId, warehouseId),
    );
    if (!posted) {
      throw createError(
        422,
        'This delivery has no warehouse yet. Choose the warehouse it is in.',
        { code: 'WAREHOUSE_REQUIRED' },
      );
    }
    log?.info({ orgId, taskId, warehouseId }, 'late receipt booked for an inspection');
  };

  /**
   * Put a just-issued GRN's goods into stock, at `quarantine` in the receiving bin.
   *
   * Stock begins at the GRN: from the moment the count is signed the material is in the building,
   * and it has to show as quarantine — counted, not usable — rather than being invisible until an
   * inspector approves it. One posting per task, each idempotent on its GRN line, so a retry or the
   * late back-post at approval can never receive the same carton twice.
   *
   * Returns the GRN lines that could not be posted (no warehouse on the receipt yet), so the caller
   * can say so rather than leaving it silent.
   */
  const postReceiptsForGrn = async (
    orgId: string,
    grnId: string,
    membershipId: string,
  ): Promise<{ notStockedGrnLineIds: string[] }> => {
    // Only an issued GRN is a receipt. A draft can still change and a cancelled one never
    // happened, and task generation (which shares this retry path) accepts both.
    const grnStatus = await repo.findGrnStatus(orgId, grnId);
    if (grnStatus !== 'issued') {
      log?.info({ orgId, grnId, grnStatus }, 'grn not issued; no receipt to post');
      return { notStockedGrnLineIds: [] };
    }

    const { rows: tasks } = await repo.listTasks(orgId, { grnId, limit: 500, offset: 0 });
    const notStockedGrnLineIds: string[] = [];

    for (const task of tasks) {
      const lotQty = lotQtyOf(task);
      if (lotQty <= 0) continue;

      const posted = await db.transaction((tx) =>
        postReceipt(tx, orgId, task, lotQty, membershipId),
      );
      if (!posted) notStockedGrnLineIds.push(task.grnLineId);
    }

    log?.info(
      { orgId, grnId, tasks: tasks.length, notStocked: notStockedGrnLineIds.length },
      'grn receipts posted to quarantine',
    );
    return { notStockedGrnLineIds };
  };

  const ensureSeeded = async (
    orgId: string,
    membershipId?: string | null,
  ): Promise<void> => {
    const seeded = await repo.isSeeded(orgId);
    if (!seeded) {
      await repo.seedDefaults(orgId, membershipId);
    }
  };

  // --- Settings -------------------------------------------------------------

  const getSettings = async (
    orgId: string,
    membershipId?: string | null,
  ): Promise<IqcSettingsResponse> => {
    await ensureSeeded(orgId, membershipId);
    const settings = await repo.getSettings(orgId);
    if (!settings) {
      throw createError(404, 'IQC settings not found', {
        code: 'IQC_SETTINGS_NOT_FOUND',
      });
    }
    return toIqcSettingsDto(settings, settings.updatedByName);
  };

  const updateSettings = async (
    orgId: string,
    input: UpdateIqcSettingsInput,
    membershipId?: string | null,
  ): Promise<IqcSettingsResponse> => {
    await ensureSeeded(orgId, membershipId);
    const before = await repo.getSettings(orgId);
    const updated = await repo.upsertSettings(orgId, input, membershipId);

    const oldVal = before ? before.mgrApproval : !input.mgrApproval;
    if (oldVal !== input.mgrApproval) {
      await repo.insertAuditLog(orgId, {
        eventType: 'setting_updated',
        entityType: 'setting',
        entityId: 'control_settings',
        createdByMembershipId: membershipId,
        details: { mgrApproval: { before: oldVal, after: input.mgrApproval } },
        note: `QC Manager approval gate changed: ${oldVal ? 'Required' : 'Optional'} → ${input.mgrApproval ? 'Required' : 'Optional'}`,
      });
    }

    const reloaded = await repo.getSettings(orgId);
    return toIqcSettingsDto(updated, reloaded?.updatedByName);
  };

  // --- AQL Plans ------------------------------------------------------------

  const listAqlPlans = async (
    orgId: string,
    membershipId?: string | null,
  ): Promise<AqlPlanListResponse> => {
    await ensureSeeded(orgId, membershipId);
    const rows = await repo.listAqlPlans(orgId);
    return {
      items: rows.map((r) => toAqlPlanDto(r, r.createdByName, r.updatedByName)),
      total: rows.length,
    };
  };

  const getAqlPlan = async (
    orgId: string,
    id: string,
    membershipId?: string | null,
  ): Promise<AqlPlanResponse> => {
    await ensureSeeded(orgId, membershipId);
    const plan = await repo.findAqlPlanById(orgId, id);
    if (!plan) {
      throw createError(404, 'AQL sampling plan not found', {
        code: 'AQL_PLAN_NOT_FOUND',
      });
    }
    return toAqlPlanDto(plan, plan.createdByName, plan.updatedByName);
  };

  const createAqlPlan = async (
    orgId: string,
    input: CreateAqlPlanInput,
    membershipId?: string | null,
  ): Promise<AqlPlanResponse> => {
    await ensureSeeded(orgId, membershipId);
    if (input.code) {
      const existing = await repo.findAqlPlanByCode(orgId, input.code);
      if (existing) {
        throw createError(409, `AQL plan with code "${input.code}" already exists`, {
          code: 'DUPLICATE_AQL_PLAN_CODE',
        });
      }
    }

    validateBrackets(input.brackets);

    const plan = await repo.createAqlPlan(orgId, input, membershipId);
    await repo.insertAuditLog(orgId, {
      eventType: 'aql_plan_created',
      entityType: 'aql_plan',
      entityId: plan.code,
      createdByMembershipId: membershipId,
      details: { bracketsCount: input.brackets.length, level: plan.inspectionLevel },
      note: `Created AQL sampling plan ${plan.code} (${plan.name}) with ${input.brackets.length} lot brackets`,
    });

    return toAqlPlanDto(plan);
  };

  const updateAqlPlan = async (
    orgId: string,
    id: string,
    input: UpdateAqlPlanInput,
    membershipId?: string | null,
  ): Promise<AqlPlanResponse> => {
    const existing = await repo.findAqlPlanById(orgId, id);
    if (!existing) {
      throw createError(404, 'AQL sampling plan not found', {
        code: 'AQL_PLAN_NOT_FOUND',
      });
    }

    if (input.brackets) {
      validateBrackets(input.brackets);
    }

    const updated = await repo.updateAqlPlan(orgId, id, input, membershipId);
    if (!updated) {
      throw createError(404, 'AQL sampling plan not found', {
        code: 'AQL_PLAN_NOT_FOUND',
      });
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'aql_plan_updated',
      entityType: 'aql_plan',
      entityId: updated.code,
      createdByMembershipId: membershipId,
      details: {
        version: updated.version,
        bracketsUpdated: !!input.brackets,
      },
      note: `Updated AQL sampling plan ${updated.code} to revision v${updated.version}`,
    });

    const reloaded = await repo.findAqlPlanById(orgId, id);
    return toAqlPlanDto(updated, reloaded?.createdByName, reloaded?.updatedByName);
  };

  const deleteAqlPlan = async (
    orgId: string,
    id: string,
    membershipId?: string | null,
  ): Promise<void> => {
    const plan = await repo.findAqlPlanById(orgId, id);
    if (!plan) {
      throw createError(404, 'AQL sampling plan not found', {
        code: 'AQL_PLAN_NOT_FOUND',
      });
    }

    const usage = await repo.checkAqlPlanUsage(orgId, id);
    if (usage.isUsed) {
      throw createError(
        409,
        `Cannot delete AQL plan "${plan.code}" because it is referenced by: ${usage.references.join(', ')}. Please deactivate it instead.`,
        { code: 'AQL_PLAN_IN_USE', references: usage.references },
      );
    }

    await repo.deleteAqlPlan(orgId, id);
    await repo.insertAuditLog(orgId, {
      eventType: 'aql_plan_deleted',
      entityType: 'aql_plan',
      entityId: plan.code,
      createdByMembershipId: membershipId,
      note: `Deleted unreferenced AQL sampling plan ${plan.code}`,
    });
  };

  const resolveSampling = async (
    orgId: string,
    planId: string,
    lotSize: number,
  ): Promise<SamplingResolutionResponse> => {
    const plan = await repo.findAqlPlanById(orgId, planId);
    if (!plan) {
      throw createError(404, 'AQL sampling plan not found', {
        code: 'AQL_PLAN_NOT_FOUND',
      });
    }

    const brackets = (plan.brackets as AqlBracket[]) || [];
    const matched = brackets.find((b) => lotSize >= b.min && lotSize <= b.max);

    if (!matched) {
      // Fallback: If lot size exceeds top bracket, pick highest; if below smallest, pick lowest
      const sorted = [...brackets].sort((a, b) => a.min - b.min);
      const fallback =
        lotSize < (sorted[0]?.min ?? 2) ? sorted[0] : sorted[sorted.length - 1];

      if (!fallback) {
        throw createError(
          422,
          `No sampling bracket found for lot size ${lotSize} in plan ${plan.code}`,
          { code: 'AQL_BRACKET_NOT_FOUND' },
        );
      }

      return {
        planId: plan.id,
        planCode: plan.code,
        lotSize,
        sampleCodeLetter: fallback.code,
        sampleSize: Math.min(fallback.sample, lotSize),
        criticalAc: fallback.cAc,
        criticalRe: fallback.cRe,
        majorAc: fallback.mAc,
        majorRe: fallback.mRe,
        minorAc: fallback.nAc,
        minorRe: fallback.nRe,
      };
    }

    return {
      planId: plan.id,
      planCode: plan.code,
      lotSize,
      sampleCodeLetter: matched.code,
      sampleSize: Math.min(matched.sample, lotSize),
      criticalAc: matched.cAc,
      criticalRe: matched.cRe,
      majorAc: matched.mAc,
      majorRe: matched.mRe,
      minorAc: matched.nAc,
      minorRe: matched.nRe,
    };
  };

  // --- Checklists -----------------------------------------------------------

  const listChecklists = async (
    orgId: string,
    filters?: ListChecklistsQuery,
    membershipId?: string | null,
  ): Promise<ChecklistListResponse> => {
    await ensureSeeded(orgId, membershipId);
    const rows = await repo.listChecklists(orgId, filters);
    return {
      items: rows.map((r) =>
        toChecklistDto(r, r.publishedByName, r.aqlPlanCode, r.aqlPlanName),
      ),
      total: rows.length,
    };
  };

  const getChecklist = async (
    orgId: string,
    id: string,
    membershipId?: string | null,
  ): Promise<ChecklistResponse> => {
    await ensureSeeded(orgId, membershipId);
    const checklist = await repo.findChecklistById(orgId, id);
    if (!checklist) {
      throw createError(404, 'Checklist not found', {
        code: 'CHECKLIST_NOT_FOUND',
      });
    }
    return toChecklistDto(
      checklist,
      checklist.publishedByName,
      checklist.aqlPlanCode,
      checklist.aqlPlanName,
    );
  };

  const createChecklist = async (
    orgId: string,
    input: CreateChecklistInput,
    membershipId?: string | null,
  ): Promise<ChecklistResponse> => {
    await ensureSeeded(orgId, membershipId);

    if (input.inspectionMethod === 'sample_based') {
      if (!input.aqlPlanId) {
        throw createError(
          422,
          'AQL sampling plan is required for sample-based inspection',
          {
            code: 'AQL_PLAN_REQUIRED',
          },
        );
      }
      const plan = await repo.findAqlPlanById(orgId, input.aqlPlanId);
      if (!plan || !plan.isActive) {
        throw createError(422, 'Selected AQL plan does not exist or is inactive', {
          code: 'INVALID_AQL_PLAN',
        });
      }
    } else {
      input.aqlPlanId = null;
    }

    const code =
      input.code ?? (await repo.allocateChecklistCode(orgId, input.materialKind));
    const latest = await repo.findLatestChecklistByCode(orgId, code);
    const version = latest ? latest.version + 1 : 1;
    const versionCode = `${code} v${version}`;

    const items: ChecklistItem[] = input.items.map((it, idx) => ({
      ...it,
      id: it.id || `CLI-${String(idx + 1).padStart(2, '0')}`,
    }));

    const checklist = await repo.createChecklist(
      orgId,
      {
        ...input,
        code,
        items,
        version,
        versionCode,
      },
      membershipId,
    );

    await repo.insertAuditLog(orgId, {
      eventType: 'checklist_published',
      entityType: 'checklist',
      entityId: checklist.versionCode,
      createdByMembershipId: membershipId,
      details: {
        materialKind: checklist.materialKind,
        inspectionMethod: checklist.inspectionMethod,
        itemCount: checklist.itemCount,
        version: checklist.version,
      },
      note: `Published checklist version ${checklist.versionCode} (${checklist.name}) with ${checklist.itemCount} parameters`,
    });

    const full = await repo.findChecklistById(orgId, checklist.id);
    return toChecklistDto(
      checklist,
      full?.publishedByName,
      full?.aqlPlanCode,
      full?.aqlPlanName,
    );
  };

  const updateChecklist = async (
    orgId: string,
    id: string,
    input: UpdateChecklistInput,
    membershipId?: string | null,
  ): Promise<ChecklistResponse> => {
    const existing = await repo.findChecklistById(orgId, id);
    if (!existing) {
      throw createError(404, 'Checklist not found', {
        code: 'CHECKLIST_NOT_FOUND',
      });
    }

    if (input.inspectionMethod === 'sample_based' && input.aqlPlanId) {
      const plan = await repo.findAqlPlanById(orgId, input.aqlPlanId);
      if (!plan || !plan.isActive) {
        throw createError(422, 'Selected AQL plan does not exist or is inactive', {
          code: 'INVALID_AQL_PLAN',
        });
      }
    } else if (input.inspectionMethod === '100_percent') {
      input.aqlPlanId = null;
    }

    const items: ChecklistItem[] | undefined = input.items
      ? input.items.map((it, idx) => ({
          ...it,
          id: it.id || `CLI-${String(idx + 1).padStart(2, '0')}`,
        }))
      : undefined;

    const updated = await repo.updateChecklist(orgId, id, {
      ...input,
      items,
    });
    if (!updated) {
      throw createError(404, 'Checklist not found', {
        code: 'CHECKLIST_NOT_FOUND',
      });
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'checklist_updated',
      entityType: 'checklist',
      entityId: updated.versionCode,
      createdByMembershipId: membershipId,
      details: {
        itemCount: updated.itemCount,
        isActive: updated.isActive,
      },
      note: `Updated checklist ${updated.versionCode}`,
    });

    const reloaded = await repo.findChecklistById(orgId, id);
    return toChecklistDto(
      updated,
      reloaded?.publishedByName,
      reloaded?.aqlPlanCode,
      reloaded?.aqlPlanName,
    );
  };

  const deleteChecklist = async (
    orgId: string,
    id: string,
    membershipId?: string | null,
  ): Promise<void> => {
    const checklist = await repo.findChecklistById(orgId, id);
    if (!checklist) {
      throw createError(404, 'Checklist not found', {
        code: 'CHECKLIST_NOT_FOUND',
      });
    }

    const usage = await repo.checkChecklistUsage(orgId, id);
    if (usage.isUsed) {
      throw createError(
        409,
        `Cannot delete checklist "${checklist.versionCode}" because it is referenced by: ${usage.references.join(', ')}. Please deactivate it instead.`,
        { code: 'CHECKLIST_IN_USE', references: usage.references },
      );
    }

    await repo.deleteChecklist(orgId, id);
    await repo.insertAuditLog(orgId, {
      eventType: 'checklist_deleted',
      entityType: 'checklist',
      entityId: checklist.versionCode,
      createdByMembershipId: membershipId,
      note: `Deleted unreferenced checklist ${checklist.versionCode}`,
    });
  };

  const publishChecklist = async (
    orgId: string,
    id: string,
    membershipId?: string | null,
  ): Promise<ChecklistResponse> => {
    const existing = await repo.findChecklistById(orgId, id);
    if (!existing) {
      throw createError(404, 'Checklist not found', {
        code: 'CHECKLIST_NOT_FOUND',
      });
    }

    const updated = await repo.updateChecklist(orgId, id, {
      isActive: true,
      publishedByMembershipId: membershipId,
    });

    if (!updated) {
      throw createError(404, 'Checklist not found', {
        code: 'CHECKLIST_NOT_FOUND',
      });
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'checklist_published',
      entityType: 'checklist',
      entityId: updated.versionCode,
      createdByMembershipId: membershipId,
      details: {
        materialKind: updated.materialKind,
        inspectionMethod: updated.inspectionMethod,
        itemCount: updated.itemCount,
        version: updated.version,
      },
      note: `Published checklist ${updated.versionCode} (${updated.name})`,
    });

    const full = await repo.findChecklistById(orgId, updated.id);
    return toChecklistDto(
      updated,
      full?.publishedByName,
      full?.aqlPlanCode,
      full?.aqlPlanName,
    );
  };

  // --- Audit Logs -----------------------------------------------------------

  const listAuditLogs = async (
    orgId: string,
    query: ListIqcAuditLogsQuery,
  ): Promise<IqcAuditLogListResponse> => {
    const { rows, total } = await repo.listAuditLogs(orgId, query);
    return {
      items: rows.map((r) => toIqcAuditLogDto(r, r.actorName)),
      total,
    };
  };

  // --- IQC Tasks & Bench Execution (Phase 2) ---------------------------------

  const listTasks = async (
    orgId: string,
    query: ListIqcTasksQuery,
  ): Promise<IqcTaskListResponse> => {
    await ensureSeeded(orgId);
    const { rows, total } = await repo.listTasks(orgId, {
      status: query.status,
      grnId: query.grnId,
      mpn: query.mpn,
      search: query.search,
      limit: query.limit,
      offset: query.offset,
    });
    return {
      items: rows.map(toIqcTaskListItemDto),
      total,
    };
  };

  const getTasksSummary = async (orgId: string): Promise<IqcTasksSummaryResponse> => {
    await ensureSeeded(orgId);
    return repo.getTasksSummary(orgId);
  };

  const getTaskTimeline = async (
    orgId: string,
    taskId: string,
  ): Promise<IqcTaskTimelineResponse> => {
    const task = await repo.findTaskById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    const auditLogs = await repo.listAuditLogs(orgId, {
      entityId: task.taskNumber,
      limit: 100,
      offset: 0,
    });

    const formatTitle = (eventType: string): string => {
      switch (eventType) {
        case 'task_generated':
          return 'Task Generated from GRN';
        case 'task_assigned':
          return 'Assigned to Inspector';
        case 'task_started':
          return 'Physical Inspection Started';
        case 'task_submitted':
          return 'Inspection Results Submitted';
        case 'task_approved':
          return 'QC Manager Electronic Sign-Off';
        case 'task_rejected':
          return 'Inspection Lot Rejected (Quarantine)';
        case 'reinspection_requested':
          return 'Re-Inspection Directive Issued';
        default:
          return eventType.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      }
    };

    const timeline: IqcTimelineItem[] = auditLogs.rows.map((log) => ({
      id: log.id,
      eventType: log.eventType,
      title: formatTitle(log.eventType),
      note: log.note,
      actorName: log.actorName,
      createdAt: log.createdAt.toISOString(),
      details: (log.details as Record<string, unknown>) || null,
    }));

    if (timeline.length === 0) {
      timeline.push({
        id: task.id,
        eventType: 'task_generated',
        title: 'Task Generated from GRN',
        note: `Lot created from GRN line for ${task.receivedQty} pcs`,
        actorName: 'System Automation',
        createdAt: task.createdAt.toISOString(),
        details: null,
      });

      if (task.assignedInspectorName) {
        timeline.push({
          id: `${task.id}-assigned`,
          eventType: 'task_assigned',
          title: 'Assigned to Inspector',
          note: `Assigned to ${task.assignedInspectorName}${task.dueDate ? ` (Due: ${new Date(task.dueDate).toLocaleDateString()})` : ''}`,
          actorName: 'Quality Manager',
          createdAt: task.createdAt.toISOString(),
          details: null,
        });
      }

      if (task.inspectedAt) {
        timeline.push({
          id: `${task.id}-submitted`,
          eventType: 'task_submitted',
          title: 'Inspection Results Submitted',
          note: `Inspected ${task.inspectedQty} pcs: ${task.passedQty} passed, ${task.failedQty} failed`,
          actorName: task.inspectedByName || 'Inspector',
          createdAt: task.inspectedAt.toISOString(),
          details: null,
        });
      }

      if (task.managerApprovedAt) {
        timeline.push({
          id: `${task.id}-approval`,
          eventType: task.status === 'approved' ? 'task_approved' : 'task_rejected',
          title:
            task.status === 'approved'
              ? 'QC Manager Electronic Sign-Off'
              : 'Inspection Lot Rejected',
          note:
            task.managerNotes ||
            (task.status === 'approved'
              ? 'Approved and released to available inventory'
              : 'Quarantined'),
          actorName: task.managerApprovedByName || 'QC Manager',
          createdAt: task.managerApprovedAt.toISOString(),
          details: null,
        });
      }
    }

    return {
      taskId: task.id,
      taskNumber: task.taskNumber,
      timeline,
    };
  };

  const getTask = async (orgId: string, taskId: string): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }
    // Both reads are independent of each other, so they go together rather than in series.
    const [timelineData, placement, categories] = await Promise.all([
      getTaskTimeline(orgId, taskId),
      repo.findTaskPlacement(orgId, taskId, task.mpn),
      lineCategories && task.inwardLineId
        ? lineCategories.forLineIds(orgId, [task.inwardLineId])
        : undefined,
    ]);
    return toIqcTaskDto(task, timelineData.timeline, {
      ...placement,
      category: (task.inwardLineId && categories?.get(task.inwardLineId)) || null,
    });
  };

  const assignTask = async (
    orgId: string,
    taskId: string,
    input: AssignTaskInput,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskRowById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    const updated = await repo.updateTask(orgId, taskId, {
      assignedInspectorMembershipId: input.assignedInspectorMembershipId,
      dueDate: input.dueDate ? new Date(input.dueDate) : null,
    });

    if (!updated) {
      throw createError(500, 'Failed to assign IQC task');
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'task_assigned',
      entityType: 'task',
      entityId: task.taskNumber,
      createdByMembershipId: membershipId,
      details: {
        assignedInspectorMembershipId: input.assignedInspectorMembershipId,
        dueDate: input.dueDate,
      },
      note: `Assigned task ${task.taskNumber} to operator`,
    });

    // The full detail, IPN and locations included: the screen caches this reply as the task,
    // so a bare row here blanked both until the next reload.
    return getTask(orgId, taskId);
  };

  const updateTaskSample = async (
    orgId: string,
    taskId: string,
    input: UpdateTaskSampleInput,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskRowById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    if (
      (task.status !== 'awaiting_iqc' && task.status !== 'reinspection_requested') ||
      task.inspectedQty > 0
    ) {
      throw createError(
        409,
        `Sample parameters can only be edited before physical inspection starts (current status: ${task.status})`,
        { code: 'INSPECTION_ALREADY_STARTED' },
      );
    }

    const taskWithDetails = await repo.findTaskById(orgId, taskId);
    if (!taskWithDetails) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    const lotInspectionQty =
      taskWithDetails.acceptedQty !== null && taskWithDetails.acceptedQty !== undefined
        ? taskWithDetails.acceptedQty
        : taskWithDetails.receivedQty;

    let inspectionMethod = input.inspectionMethod ?? task.inspectionMethod;
    let aqlPlanId = input.aqlPlanId !== undefined ? input.aqlPlanId : task.aqlPlanId;
    let sampleSize: number | null = task.sampleSize;
    let requiredInspQty: number = task.requiredInspQty;

    if (inspectionMethod === '100_percent') {
      sampleSize = lotInspectionQty;
      requiredInspQty = lotInspectionQty;
      aqlPlanId = null;
    } else if (inspectionMethod === 'custom_sample') {
      if (!input.sampleSize && !input.requiredInspQty) {
        throw createError(422, 'Sample size is required for custom sampling', {
          code: 'SAMPLE_SIZE_REQUIRED',
        });
      }
      const chosenSize = input.sampleSize ?? input.requiredInspQty!;
      if (chosenSize > lotInspectionQty) {
        throw createError(
          422,
          `Sample size (${chosenSize}) cannot exceed lot quantity (${lotInspectionQty})`,
          { code: 'SAMPLE_SIZE_EXCEEDS_LOT' },
        );
      }
      sampleSize = chosenSize;
      requiredInspQty = chosenSize;
    } else {
      inspectionMethod = 'sample_based';
      if (input.sampleSize && input.sampleSize > 0) {
        if (input.sampleSize > lotInspectionQty) {
          throw createError(
            422,
            `Sample size (${input.sampleSize}) cannot exceed lot quantity (${lotInspectionQty})`,
            { code: 'SAMPLE_SIZE_EXCEEDS_LOT' },
          );
        }
        sampleSize = input.sampleSize;
        requiredInspQty = sampleSize;
      } else if (aqlPlanId) {
        const plan = await repo.findAqlPlanById(orgId, aqlPlanId);
        if (plan && Array.isArray(plan.brackets)) {
          const brackets = plan.brackets as AqlBracket[];
          const matched =
            brackets.find(
              (b) => lotInspectionQty >= b.min && lotInspectionQty <= b.max,
            ) || brackets[brackets.length - 1];
          if (matched) {
            sampleSize = Math.min(matched.sample, lotInspectionQty);
            requiredInspQty = sampleSize;
          }
        }
      } else {
        throw createError(
          422,
          'AQL sampling plan or sample size is required for sample-based inspection',
          { code: 'AQL_PLAN_REQUIRED' },
        );
      }
    }

    const updated = await repo.updateTask(orgId, taskId, {
      inspectionMethod,
      aqlPlanId,
      sampleSize,
      requiredInspQty,
    });

    if (!updated) {
      throw createError(500, 'Failed to update IQC task sample configuration');
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'sample_updated',
      entityType: 'task',
      entityId: task.taskNumber,
      createdByMembershipId: membershipId,
      details: {
        previousMethod: task.inspectionMethod,
        newMethod: inspectionMethod,
        previousSampleSize: task.sampleSize,
        newSampleSize: sampleSize,
        previousRequiredInspQty: task.requiredInspQty,
        newRequiredInspQty: requiredInspQty,
        aqlPlanId,
        notes: input.notes,
      },
      note: `Sampling method updated to ${inspectionMethod} (${requiredInspQty} pcs required) before inspection start.`,
    });

    // The full detail, IPN and locations included: the screen caches this reply as the task,
    // so a bare row here blanked both until the next reload.
    return getTask(orgId, taskId);
  };

  const startTask = async (
    orgId: string,
    taskId: string,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskRowById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    if (task.status !== 'awaiting_iqc' && task.status !== 'reinspection_requested') {
      throw createError(
        409,
        `Task is currently in '${task.status}' status and cannot be started`,
        { code: 'INVALID_TASK_STATUS' },
      );
    }

    const updated = await repo.updateTask(orgId, taskId, {
      status: 'in_progress',
      inspectedByMembershipId: membershipId,
    });

    if (!updated) {
      throw createError(500, 'Failed to start IQC task');
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'task_started',
      entityType: 'task',
      entityId: task.taskNumber,
      createdByMembershipId: membershipId,
      note: `Operator started inspection on ${task.taskNumber}`,
    });

    // The full detail, IPN and locations included: the screen caches this reply as the task,
    // so a bare row here blanked both until the next reload.
    return getTask(orgId, taskId);
  };

  const submitInspection = async (
    orgId: string,
    taskId: string,
    input: SubmitInspectionInput,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const taskWithDetails = await repo.findTaskById(orgId, taskId);
    if (!taskWithDetails) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    if (
      taskWithDetails.status !== 'awaiting_iqc' &&
      taskWithDetails.status !== 'in_progress' &&
      taskWithDetails.status !== 'reinspection_requested'
    ) {
      throw createError(
        409,
        `Cannot submit inspection: task is already in '${taskWithDetails.status}' status`,
        { code: 'TASK_ALREADY_SUBMITTED' },
      );
    }

    const lotInspectionQty =
      taskWithDetails.acceptedQty !== null && taskWithDetails.acceptedQty !== undefined
        ? taskWithDetails.acceptedQty
        : taskWithDetails.receivedQty;

    if (input.inspectedQty > lotInspectionQty) {
      throw createError(
        422,
        `Inspected quantity (${input.inspectedQty}) cannot exceed total lot quantity (${lotInspectionQty})`,
        { code: 'INSPECTED_QTY_EXCEEDS_LOT' },
      );
    }

    if (input.passedQty + input.failedQty !== input.inspectedQty) {
      throw createError(
        422,
        `Passed quantity (${input.passedQty}) + Failed quantity (${input.failedQty}) must equal Inspected quantity (${input.inspectedQty})`,
        { code: 'INVALID_QUANTITY_SPLIT' },
      );
    }

    /*
     * The recorded defects have to account for the failed units exactly.
     *
     * `failedQty` is what the lot is judged on — it drives the accept/reject call and the
     * quantity held back from stock — while the defect rows are what say WHY. Letting the two
     * disagree produces an inspection that condemns four units and explains one, which is
     * unusable evidence for the NCR raised off it and for any claim against the vendor.
     *
     * Enforced here rather than in the Zod schema because it is a rule ACROSS two fields of the
     * body, and the schema's job is the shape of each. It also covers the empty case on its own:
     * failing units with no defect rows sums to zero and is refused, which is the same mistake
     * seen from the other side.
     */
    const defectUnits = input.defectSummary.reduce(
      (total, defect) => total + (defect.affectedUnits ?? 0),
      0,
    );
    if (defectUnits !== input.failedQty) {
      throw createError(
        422,
        `Units affected across the recorded defects (${defectUnits}) must equal the failed quantity (${input.failedQty})`,
        {
          code: 'DEFECT_UNITS_MISMATCH',
          details: { defectUnits, failedQty: input.failedQty },
        },
      );
    }

    // One list: `attachments` is the older field. Deduping by documentId so a client that
    // still sends the same files on both keys cannot store the lot photo four times.
    const seenPhotoIds = new Set<string>();
    const componentPhotos = [
      ...(input.componentPhotos ?? []),
      ...(input.attachments ?? []),
    ].filter((photo) => {
      if (!photo.documentId || seenPhotoIds.has(photo.documentId)) return false;
      seenPhotoIds.add(photo.documentId);
      return true;
    });
    const paramPhotosCount = input.parameterResults.reduce(
      (acc, p) => acc + evidenceCount(p),
      0,
    );
    const defectPhotosCount = input.defectSummary.reduce(
      (acc, d) => acc + evidenceCount(d),
      0,
    );

    const totalPhotos = componentPhotos.length + paramPhotosCount + defectPhotosCount;

    /*
     * Photos of a failure are optional. The bench cannot always photograph a defect (a reading
     * out of tolerance has nothing to show), and refusing the submit left the lot stuck in
     * inspection. A failure submitted without evidence is logged so it can still be followed up.
     */
    const hasFailure =
      input.failedQty > 0 ||
      input.defectSummary.length > 0 ||
      input.parameterResults.some((p) => p.status === 'fail');
    const unevidenced = input.defectSummary.filter((d) => evidenceCount(d) === 0);
    if (hasFailure && (unevidenced.length > 0 || totalPhotos === 0)) {
      log?.info(
        {
          orgId,
          taskId,
          totalPhotos,
          unevidencedParameterIds: unevidenced.map((d) => d.parameterId),
        },
        'iqc failure submitted without photo evidence',
      );
    }

    const finalParameterResults: unknown[] = [...input.parameterResults];
    if (componentPhotos.length > 0) {
      finalParameterResults.unshift({
        parameterId: 'COMPONENT_INSPECTION_PHOTO',
        name: 'Component & Physical Packaging Inspection Photos',
        status: 'pass',
        photos: componentPhotos,
      });
    }

    const settings = await repo.getSettings(orgId);
    const hasDefects = input.failedQty > 0;

    let targetStatus = 'pending_approval';
    let qualityHold = true;

    // If clean pass (no defects) and organization does NOT require manager sign-off:
    if (!hasDefects && !settings?.mgrApproval) {
      targetStatus = 'approved';
      qualityHold = false;
    }

    const updated = await repo.updateTask(orgId, taskId, {
      status: targetStatus,
      qualityHold,
      inspectedQty: input.inspectedQty,
      passedQty: input.passedQty,
      failedQty: input.failedQty,
      parameterResults: finalParameterResults,
      defectSummary: input.defectSummary,
      inspectedByMembershipId: membershipId,
      inspectedAt: new Date(),
    });

    if (!updated) {
      throw createError(500, 'Failed to submit inspection');
    }

    // If auto-approved (mgrApproval: false and clean pass), post stock immediately inside transaction
    if (targetStatus === 'approved') {
      await releaseTask(
        orgId,
        taskId,
        {
          ...taskWithDetails,
          passedQty: input.passedQty,
          failedQty: input.failedQty,
          inspectedQty: input.inspectedQty,
        },
        {
          status: targetStatus,
          qualityHold: false,
        },
        membershipId,
      );
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'task_submitted',
      entityType: 'task',
      entityId: taskWithDetails.taskNumber,
      createdByMembershipId: membershipId,
      details: {
        inspectedQty: input.inspectedQty,
        passedQty: input.passedQty,
        failedQty: input.failedQty,
        defectsLogged: input.defectSummary.length,
        resultingStatus: targetStatus,
      },
      note: `Inspection submitted for ${taskWithDetails.taskNumber}: ${input.passedQty} passed, ${input.failedQty} failed`,
    });

    // The full detail, IPN and locations included: the screen caches this reply as the task,
    // so a bare row here blanked both until the next reload.
    return getTask(orgId, taskId);
  };

  const approveTask = async (
    orgId: string,
    taskId: string,
    input: ApproveTaskInput,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskRowById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    if (task.status === 'approved') {
      throw createError(409, 'Task has already been approved', {
        code: 'TASK_ALREADY_APPROVED',
      });
    }

    // Only a SUBMITTED inspection can be approved. `in_progress` used to pass too, which let a
    // lot be released to stock before anyone had recorded a single reading.
    if (task.status !== 'pending_approval') {
      throw createError(
        409,
        `Only tasks in pending_approval can be approved (current: ${task.status})`,
        { code: 'INVALID_TASK_STATUS' },
      );
    }

    // The NCR decides what happens to the failed units, so it is closed before the verdict:
    // approving first would park them in `rejected` and leave the decision nothing to act on.
    const { openNcrNumber } = await repo.findNcrHoldForTask(orgId, taskId);
    if (openNcrNumber) {
      throw createError(409, `Close ${openNcrNumber} before approving this inspection`, {
        code: 'NCR_OPEN_ON_TASK',
        ncrNumber: openNcrNumber,
      });
    }

    const taskWithDetails = await repo.findTaskById(orgId, taskId);
    if (!taskWithDetails) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    /*
     * Approval is the manager's call, so a sample over its plan's acceptance number does not
     * block it. The release still credits only what was not found defective and moves the
     * failed quantity to quality hold; the override is logged so it stays traceable.
     */
    const allowed = sampleAcceptanceNumber(taskWithDetails);
    if (allowed !== null && taskWithDetails.failedQty > allowed) {
      log?.warn(
        {
          orgId,
          taskId,
          failedQty: taskWithDetails.failedQty,
          acceptanceNumber: allowed,
        },
        'approving a lot whose sample exceeded the AQL acceptance number',
      );
    }

    const updated = await releaseTask(
      orgId,
      taskId,
      taskWithDetails,
      {
        status: 'approved',
        qualityHold: false,
        managerApprovedByMembershipId: membershipId,
        managerApprovedAt: new Date(),
        managerNotes: input.notes ?? null,
      },
      membershipId,
      input.warehouseId,
    );

    if (!updated) {
      throw createError(500, 'Failed to approve IQC task');
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'task_approved',
      entityType: 'task',
      entityId: task.taskNumber,
      createdByMembershipId: membershipId,
      details: {
        passedQty: task.passedQty,
        releasedToStock: true,
        notes: input.notes,
      },
      note: `QC Manager signed off and approved ${task.taskNumber}. Released to usable inventory stock.`,
    });

    // The full detail, IPN and locations included: the screen caches this reply as the task,
    // so a bare row here blanked both until the next reload.
    return getTask(orgId, taskId);
  };

  const rejectTask = async (
    orgId: string,
    taskId: string,
    input: RejectTaskInput,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskRowById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    if (task.status === 'rejected') {
      throw createError(409, 'Task has already been rejected', {
        code: 'TASK_ALREADY_REJECTED',
      });
    }
    // Approval already released the lot to usable stock. Rejecting it now would flip the task
    // while the stock stayed released; a defect found after release is an NCR's job.
    if (task.status === 'approved') {
      throw createError(
        409,
        'This lot was already approved and released to stock. Raise an NCR against it instead.',
        { code: 'TASK_ALREADY_APPROVED' },
      );
    }

    const taskWithDetails = await repo.findTaskById(orgId, taskId);
    if (!taskWithDetails) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }
    const lotQty = lotQtyOf(taskWithDetails);

    /*
     * THE VERDICT AND THE STOCK MOVE TOGETHER. Rejecting used to change only the task, so the
     * whole lot stayed in quarantine — and an NCR, which acts only on `rejected` stock, then found
     * nothing to scrap, return or concede. The lot moves quarantine -> rejected on the hold rack in
     * the same transaction as the status.
     */
    const { updated, stockPosted } = await db.transaction(async (tx) => {
      const row = await createIqcRepository(tx).updateTask(orgId, taskId, {
        status: 'rejected',
        qualityHold: true,
        managerApprovedByMembershipId: membershipId,
        managerApprovedAt: new Date(),
        managerNotes: `REJECTED: ${input.reason}${input.notes ? ` - ${input.notes}` : ''}`,
      });
      if (!row || lotQty <= 0) return { updated: row, stockPosted: false };

      const arrival = await arrivalOf(
        tx,
        orgId,
        taskWithDetails,
        membershipId,
        input.warehouseId,
      );
      if (!arrival) return { updated: row, stockPosted: false };
      const { stock } = arrival;

      // Units a closed NCR already took out of quarantine are not this verdict's to move.
      const { settledQty } = await createIqcRepository(tx).findNcrHoldForTask(
        orgId,
        taskId,
      );
      const toReject = Math.max(0, lotQty - settledQty);
      if (toReject === 0) return { updated: row, stockPosted: false };

      // Back-post the receipt for a GRN issued before receipts were posted at issue.
      const onHandInQuarantine = (
        await stock.listPositions(orgId, {
          iqcTaskId: task.id,
          qualityState: 'quarantine',
        })
      ).positions.reduce((sum, p) => sum + p.quantity, 0);
      if (toReject > onHandInQuarantine) {
        await stock.postTransaction({
          orgId,
          reason: 'grn_receipt',
          sourceKind: 'grn_line',
          sourceId: taskWithDetails.grnLineId,
          idempotencyKey: `grn-receipt:${taskWithDetails.grnLineId}`,
          membershipId,
          legs: [
            {
              materialId: arrival.itemId,
              binId: arrival.receivingBinId,
              lotId: arrival.lotId,
              qualityState: 'quarantine',
              quantity: toReject - onHandInQuarantine,
            },
          ],
        });
      }

      const holdBinId = await stock
        .resolveSystemBin(orgId, arrival.warehouseId, 'quality_hold')
        .catch(() => arrival.receivingBinId);
      await stock.postTransaction({
        orgId,
        reason: 'iqc_reject',
        sourceKind: 'iqc_task',
        sourceId: task.id,
        idempotencyKey: `iqc-reject:${task.id}`,
        membershipId,
        legs: [
          {
            materialId: arrival.itemId,
            binId: arrival.receivingBinId,
            lotId: arrival.lotId,
            qualityState: 'quarantine',
            quantity: -toReject,
          },
          {
            materialId: arrival.itemId,
            binId: holdBinId,
            lotId: arrival.lotId,
            qualityState: 'rejected',
            quantity: toReject,
          },
        ],
      });
      return { updated: row, stockPosted: true };
    });

    if (!updated) {
      throw createError(500, 'Failed to reject IQC task');
    }

    const refreshed = await repo.findTaskById(orgId, taskId);
    if (refreshed) {
      await repo.updateGrnLineVerdict(
        orgId,
        refreshed.grnLineId,
        0,
        refreshed.receivedQty,
      );
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'task_rejected',
      entityType: 'task',
      entityId: task.taskNumber,
      createdByMembershipId: membershipId,
      details: {
        reason: input.reason,
        notes: input.notes,
        heldInQuarantine: true,
        rejectedQty: lotQty,
        stockPosted,
      },
      note: `QC Manager rejected ${task.taskNumber}: ${input.reason}. Material quarantined for RTV.`,
    });

    // Full detail, as every other action returns; see `getTask`.
    return getTask(orgId, taskId);
  };

  const requestReinspection = async (
    orgId: string,
    taskId: string,
    input: RequestReinspectionInput,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskRowById(orgId, taskId);
    if (!task) {
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    }

    const historyEntry = {
      run: task.reinspectionCount + 1,
      directive: input.directive,
      requestedAt: new Date().toISOString(),
      requestedByMembershipId: membershipId,
      priorInspectedQty: task.inspectedQty,
      priorPassedQty: task.passedQty,
      priorFailedQty: task.failedQty,
      priorParameterResults: task.parameterResults,
      priorDefectSummary: task.defectSummary,
    };

    const priorHistory = Array.isArray(task.reinspectionHistory)
      ? task.reinspectionHistory
      : [];

    const updated = await repo.updateTask(orgId, taskId, {
      status: 'reinspection_requested',
      qualityHold: true,
      reinspectionCount: task.reinspectionCount + 1,
      reinspectionDirective: input.directive,
      reinspectionHistory: [...priorHistory, historyEntry],
      inspectedQty: 0,
      passedQty: 0,
      failedQty: 0,
    });

    if (!updated) {
      throw createError(500, 'Failed to request re-inspection');
    }

    await repo.insertAuditLog(orgId, {
      eventType: 'task_reinspection_requested',
      entityType: 'task',
      entityId: task.taskNumber,
      createdByMembershipId: membershipId,
      details: {
        directive: input.directive,
        reinspectionCount: task.reinspectionCount + 1,
      },
      note: `QC Manager requested re-inspection for ${task.taskNumber}: ${input.directive}`,
    });

    // The full detail, IPN and locations included: the screen caches this reply as the task,
    // so a bare row here blanked both until the next reload.
    return getTask(orgId, taskId);
  };

  const generateTasksFromGrn = async (
    orgId: string,
    grnId: string,
    membershipId?: string,
  ): Promise<IqcTaskListResponse> => {
    await ensureSeeded(orgId, membershipId);
    const lines = await repo.findGrnLinesForTaskCreation(orgId, grnId);
    if (lines.length === 0) {
      throw createError(404, 'No lines found on this GRN', {
        code: 'GRN_LINES_NOT_FOUND',
      });
    }

    const checklistCache = new Map<MaterialKind, IqcChecklistRow | null>();
    const aqlPlanCache = new Map<string, IqcAqlPlanRow | null>();

    for (const line of lines) {
      const existing = await repo.findTaskByGrnLineId(orgId, line.grnLineId);

      // Inspect ONLY accepted quantities if judged. If unjudged (null), fallback to receivedQty.
      const lotInspectionQty =
        line.acceptedQty !== null && line.acceptedQty !== undefined
          ? line.acceptedQty
          : line.receivedQty;

      // If nothing accepted to inspect (e.g. acceptedQty === 0 because all rejected):
      if (lotInspectionQty <= 0) {
        if (existing && existing.status === 'awaiting_iqc') {
          await repo.deleteTask(orgId, existing.id);
        }
        continue;
      }

      const materialKind = (line.materialKind as MaterialKind) || 'component';
      let checklist = checklistCache.get(materialKind);
      if (checklist === undefined) {
        checklist = await repo.findDefaultChecklistForKind(orgId, materialKind);
        checklistCache.set(materialKind, checklist);
      }
      if (!checklist) {
        throw createError(
          422,
          `No active checklist found for material kind '${materialKind}'`,
          { code: 'CHECKLIST_NOT_FOUND' },
        );
      }

      const is100Percent = checklist.inspectionMethod === '100_percent';
      let sampleSize: number | null = null;
      let requiredInspQty = lotInspectionQty;

      if (!is100Percent) {
        let aqlPlan: IqcAqlPlanRow | null = null;
        if (checklist.aqlPlanId) {
          if (aqlPlanCache.has(checklist.aqlPlanId)) {
            aqlPlan = aqlPlanCache.get(checklist.aqlPlanId)!;
          } else {
            aqlPlan = (await repo.findAqlPlanById(orgId, checklist.aqlPlanId)) ?? null;
            aqlPlanCache.set(checklist.aqlPlanId, aqlPlan);
          }
        }
        if (!aqlPlan) {
          const defaultPlans = await repo.listAqlPlans(orgId);
          aqlPlan = defaultPlans[0] ?? null;
        }

        if (aqlPlan && Array.isArray(aqlPlan.brackets)) {
          const brackets = aqlPlan.brackets as AqlBracket[];
          const matched =
            brackets.find(
              (b) => lotInspectionQty >= b.min && lotInspectionQty <= b.max,
            ) || brackets[brackets.length - 1];
          if (matched) {
            sampleSize = Math.min(matched.sample, lotInspectionQty);
            requiredInspQty = sampleSize;
          }
        }
      }

      if (existing) {
        // If task already exists and is still awaiting inspection, synchronize sample size
        // and required inspection quantity with the accepted carton quantity.
        if (
          existing.status === 'awaiting_iqc' &&
          existing.inspectionMethod !== 'custom_sample'
        ) {
          if (
            existing.sampleSize !== sampleSize ||
            existing.requiredInspQty !== requiredInspQty
          ) {
            await repo.updateTask(orgId, existing.id, {
              sampleSize,
              requiredInspQty,
            });
          }
        }
        continue;
      }

      const taskNumber = await repo.allocateTaskNumber(orgId);
      const newTask = await repo.createTask({
        orgId,
        taskNumber,
        grnLineId: line.grnLineId,
        checklistId: checklist.id,
        aqlPlanId: checklist.aqlPlanId,
        inspectionMethod: checklist.inspectionMethod,
        sampleSize,
        requiredInspQty,
        status: 'awaiting_iqc',
        qualityHold: true,
      });

      await repo.insertAuditLog(orgId, {
        eventType: 'task_created',
        entityType: 'task',
        entityId: newTask.taskNumber,
        createdByMembershipId: membershipId ?? null,
        details: {
          grnId,
          grnLineId: line.grnLineId,
          mpn: line.mpn,
          receivedQty: line.receivedQty,
          acceptedQty: line.acceptedQty,
          lotInspectionQty,
          requiredInspQty,
          inspectionMethod: checklist.inspectionMethod,
        },
        note: `Created IQC task ${newTask.taskNumber} for MPN ${line.mpn} (Lot: ${line.lotNumber ?? 'N/A'}, Accepted: ${lotInspectionQty} pcs)`,
      });
    }

    // Return all tasks for this GRN in one single batch query with joined details
    const allGrnTasks = await repo.listTasks(orgId, {
      grnId,
      limit: 500,
      offset: 0,
    });

    return {
      items: allGrnTasks.rows.map(toIqcTaskListItemDto),
      total: allGrnTasks.total,
    };
  };

  /**
   * Place an approved lot into a bin the org owns.
   *
   * When approval already posted the quantity into receiving, this moves it. When approval
   * could not post — it had no warehouse to resolve a receiving bin from — the receipt is
   * back-posted here first, and then moved.
   *
   * The back-post goes into the RECEIVING bin of the warehouse the chosen bin belongs to, never
   * into the chosen bin itself. Writing it into the storage bin would be quicker and would leave
   * the same closing balance, but it would state in the ledger that the goods were on that shelf
   * at receipt and at inspection, which is not where they were: they were at the dock, and the
   * move to the shelf is this very action. The ledger is evidence about material that physically
   * moved, so a row that names the wrong place is worse than no row.
   *
   * Only a warehouse with no receiving bin at all falls back to the chosen bin — a provisioning
   * gap that must not block a delivery someone is holding in their hands.
   */
  const putAwayTask = async (
    orgId: string,
    taskId: string,
    input: PutAwayTaskInput,
    membershipId: string,
  ): Promise<IqcTaskResponse> => {
    const task = await repo.findTaskById(orgId, taskId);
    if (!task)
      throw createError(404, 'IQC task not found', { code: 'IQC_TASK_NOT_FOUND' });
    if (task.status !== 'approved') {
      throw createError(409, 'Approve the inspection before putting it away', {
        code: 'INVALID_TASK_STATUS',
      });
    }
    if (task.passedQty <= 0) {
      throw createError(422, 'Nothing passed to put away', {
        code: 'NOTHING_TO_PUT_AWAY',
      });
    }

    await db.transaction(async (tx) => {
      const txRepo = createIqcRepository(tx);
      const stock = createStockService({ repo: createStockRepository(tx), db: tx });
      const bin = await txRepo.findBin(orgId, input.binId, tx);
      if (!bin) {
        throw createError(404, 'Bin not found', { code: 'BIN_NOT_FOUND' });
      }
      if (bin.status !== 'active') {
        throw createError(422, 'That bin is not active', { code: 'BIN_NOT_ACTIVE' });
      }
      if (
        bin.purpose === 'receiving' ||
        bin.purpose === 'quality_hold' ||
        bin.purpose === 'scrap'
      ) {
        throw createError(
          422,
          'Passed quantity goes to a storage bin, not receiving, quality hold, or scrap',
          { code: 'BIN_NOT_STORABLE' },
        );
      }
      // Any active warehouse of the org: the store may shelve a delivery somewhere other than the
      // building it arrived at. The move is still one ledger posting out of the receiving bin, so
      // where the stock came from stays on record.
      if (task.warehouseId && bin.warehouseId !== task.warehouseId) {
        log?.info(
          {
            orgId,
            taskId,
            fromWarehouseId: task.warehouseId,
            toWarehouseId: bin.warehouseId,
          },
          'iqc lot put away into another warehouse',
        );
      }

      const available = (
        await stock.listPositions(orgId, {
          iqcTaskId: task.id,
          qualityState: 'available',
        })
      ).positions.filter((position) => position.quantity > 0);

      const sources = available.filter((position) => position.binId !== bin.id);
      if (sources.length > 0) {
        for (const source of sources) {
          await stock.putaway(
            orgId,
            {
              materialId: source.materialId,
              lotId: source.lotId,
              fromBinId: source.binId,
              placements: [{ toBinId: bin.id, quantity: source.quantity }],
              allowCategoryMismatch: input.allowCategoryMismatch,
            },
            membershipId,
          );
        }
        return;
      }
      if (available.some((position) => position.binId === bin.id)) {
        throw createError(409, 'This lot is already in that bin', {
          code: 'ALREADY_PUT_AWAY',
        });
      }

      const lotQty = task.acceptedQty ?? task.receivedQty;
      const releasedQty =
        task.inspectionMethod === '100_percent'
          ? task.passedQty
          : Math.max(0, lotQty - task.failedQty);
      const { itemId } = await txRepo.resolveArrivalContext(
        orgId,
        task,
        membershipId,
        tx,
        bin.warehouseId,
      );
      const lotId = await lotOfTask(stock, orgId, itemId, task, membershipId);
      /*
       * Where the goods WERE while they were being received and inspected. `resolveSystemBin`
       * refuses rather than inventing one, and that refusal must not fail the put-away, so a
       * warehouse without the bin falls back to the one the operator picked.
       */
      const arrivalBinId = await stock
        .resolveSystemBin(orgId, bin.warehouseId, 'receiving')
        .catch(() => bin.id);

      const onHandInQuarantine = (
        await stock.listPositions(orgId, {
          iqcTaskId: task.id,
          qualityState: 'quarantine',
        })
      ).positions.reduce((sum, position) => sum + position.quantity, 0);
      const shortfall = releasedQty + task.failedQty - onHandInQuarantine;
      if (shortfall > 0) {
        await stock.postTransaction({
          orgId,
          reason: 'grn_receipt',
          sourceKind: 'grn_line',
          sourceId: task.grnLineId,
          idempotencyKey: `grn-receipt:${task.grnLineId}`,
          membershipId,
          legs: [
            {
              materialId: itemId,
              binId: arrivalBinId,
              lotId,
              qualityState: 'quarantine',
              quantity: shortfall,
            },
          ],
        });
      }
      if (releasedQty > 0) {
        await stock.postTransaction({
          orgId,
          reason: 'iqc_release',
          sourceKind: 'iqc_task',
          sourceId: task.id,
          idempotencyKey: `iqc-release:${task.id}`,
          membershipId,
          legs: [
            {
              materialId: itemId,
              binId: arrivalBinId,
              lotId,
              qualityState: 'quarantine',
              quantity: -releasedQty,
            },
            {
              materialId: itemId,
              binId: arrivalBinId,
              lotId,
              qualityState: 'available',
              quantity: releasedQty,
            },
          ],
        });
      }

      /*
       * THE FAILED UNITS MUST REACH `rejected`, on this path as much as on approval's.
       *
       * The back-posted receipt above covers `releasedQty + failedQty`, but only `releasedQty` is
       * then released — so without this the failures sit in `quarantine` forever, and an NCR
       * raised against the inspection finds nothing to scrap, return or concede. `rejected` stock
       * is the quantity an NCR disposition acts on; leaving it in quarantine makes the whole
       * quality trail inert.
       */
      if (task.failedQty > 0) {
        const holdBinId = await stock
          .resolveSystemBin(orgId, bin.warehouseId, 'quality_hold')
          .catch(() => arrivalBinId);
        await stock.postTransaction({
          orgId,
          reason: 'iqc_reject',
          sourceKind: 'iqc_task',
          sourceId: task.id,
          idempotencyKey: `iqc-reject:${task.id}`,
          membershipId,
          legs: [
            {
              materialId: itemId,
              binId: arrivalBinId,
              lotId,
              qualityState: 'quarantine',
              quantity: -task.failedQty,
            },
            {
              materialId: itemId,
              binId: holdBinId,
              lotId,
              qualityState: 'rejected',
              quantity: task.failedQty,
            },
          ],
        });
      }

      /*
       * The move the operator actually asked for. Skipped when the fallback above already put
       * the material in the chosen bin, since a leg from a bin to itself is not a movement.
       */
      if (arrivalBinId !== bin.id && releasedQty > 0) {
        await stock.putaway(
          orgId,
          {
            materialId: itemId,
            lotId,
            fromBinId: arrivalBinId,
            placements: [{ toBinId: bin.id, quantity: releasedQty }],
            allowCategoryMismatch: input.allowCategoryMismatch,
          },
          membershipId,
        );
      }
    });

    // The full detail, IPN and locations included: the screen caches this reply as the task,
    // so a bare row here blanked both until the next reload.
    return getTask(orgId, taskId);
  };

  return {
    getSettings,
    updateSettings,
    listAqlPlans,
    getAqlPlan,
    createAqlPlan,
    updateAqlPlan,
    deleteAqlPlan,
    resolveSampling,
    listChecklists,
    getChecklist,
    createChecklist,
    updateChecklist,
    publishChecklist,
    deleteChecklist,
    listAuditLogs,
    listTasks,
    getTasksSummary,
    getTask,
    getTaskTimeline,
    assignTask,
    updateTaskSample,
    startTask,
    submitInspection,
    approveTask,
    putAwayTask,
    rejectTask,
    requestReinspection,
    generateTasksFromGrn,
    postReceiptsForGrn,
    bookReceiptForTask,
  };
};

export type IqcService = ReturnType<typeof createIqcService>;
