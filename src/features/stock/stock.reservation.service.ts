import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import { stockOrgOf, type DemandScope } from './stock.demand.repository.js';
import type { StockDemandService } from './stock.demand.service.js';
import { createStockRepository, type StockRepository } from './stock.repository.js';
import { istDate } from '../fx/index.js';
import {
  endOfIstDay,
  toReservation,
  toReservationEvent,
} from './stock.reservation.dto.js';
import {
  createStockReservationRepository,
  type ReservationListRow,
  type StockReservationRepository,
} from './stock.reservation.repository.js';
import type {
  ListReservationsQuery,
  MaterialReservationEventList,
  MaterialReservationEventsQuery,
  Reservation,
  ReservationEvent,
  ReservationList,
  SetReservationInput,
} from './stock.reservation.schema.js';

/**
 * Stock reservations: a quantity of one item set aside, by hand, for one project.
 *
 * THE RULES, all checked inside one transaction with the item locked:
 *   - only usable stock can be held (quality-cleared, in date, unblocked, our own);
 *   - stock another project holds cannot be taken;
 *   - a project cannot hold more of an item than it needs;
 *   - one live reservation per item per project, and every change writes a history row.
 *
 * Only an INCREASE is checked against stock and need. Lowering or releasing is always allowed,
 * because that is exactly what someone does after a scrap or a BOM change left a reservation
 * promising more than there is.
 */
export const createStockReservationService = (deps: {
  db: DbClient;
  repo: StockReservationRepository;
  stockRepo: Pick<StockRepository, 'sumShippableByMaterial'>;
  demand: Pick<StockDemandService, 'getProjectNeeds'>;
  log?: Logger;
}) => {
  const { db, repo, stockRepo, demand, log } = deps;

  /** A won order's reservations are fixed: nothing about them changes by hand. */
  const refuseIfLocked = async (vendorOrgId: string, projectId: string) => {
    if (await repo.isLocked(vendorOrgId, projectId)) {
      throw createError(
        409,
        "The customer accepted your quote for this project, so its reservations can't be changed.",
        { code: 'RESERVATION_LOCKED' },
      );
    }
  };

  /** Each item's usable stock and what every project holds of it, read in two queries. */
  const holdsFor = async (orgId: string, materialIds: string[]) => {
    const ids = [...new Set(materialIds)];
    const [stock, held] = await Promise.all([
      stockRepo.sumShippableByMaterial(orgId, ids),
      repo.sumActiveByMaterial(orgId, ids),
    ]);
    const usable = new Map(stock.map((row) => [row.materialId, row.usable]));
    const reserved = new Map(held.map((row) => [row.materialId, row.reserved]));
    return (materialId: string) => ({
      usable: usable.get(materialId) ?? 0,
      reserved: reserved.get(materialId) ?? 0,
    });
  };

  const present = async (orgId: string, rows: ReservationListRow[]) => {
    const hold = await holdsFor(
      orgId,
      rows.map((row) => row.materialId),
    );
    const now = new Date();
    return rows.map((row) => toReservation(row, hold(row.materialId), now));
  };

  /** One reservation in its response shape. */
  const getOne = async (orgId: string, id: string): Promise<Reservation> => {
    const { rows } = await repo.list(orgId, {
      ids: [id],
      statuses: ['active', 'released', 'consumed'],
      limit: 1,
      offset: 0,
    });
    if (!rows[0])
      throw createError(404, 'Reservation not found', { code: 'RESERVATION_NOT_FOUND' });
    const [reservation] = await present(orgId, rows);
    return reservation!;
  };

  /**
   * Set how much of an item is held for a project: create, change or — at zero — release.
   *
   * The project's need is read before the transaction: it parses BOMs, which can mean fetching a
   * file, and must not run while the item is locked. Need is a property of the project's
   * specification, not of stock, so reading it early cannot let two reservations race.
   */
  const setReservation = async (ctx: {
    scope: DemandScope;
    projectId: string;
    materialId: string;
    input: SetReservationInput;
    membershipId: string;
  }): Promise<Reservation | null> => {
    const { scope, projectId, materialId, input, membershipId } = ctx;
    const orgId = stockOrgOf(scope);
    await refuseIfLocked(orgId, projectId);
    // A hold that ended before today would be released by the next nightly run the moment it was
    // saved. Today itself is allowed: it is held to the end of the day.
    if (input.quantity > 0 && input.holdUntil && input.holdUntil < istDate(new Date())) {
      throw createError(400, 'The hold date cannot be in the past', {
        code: 'RESERVATION_HOLD_IN_PAST',
      });
    }
    const needs = await demand.getProjectNeeds({ scope, projectId });

    const result = await db.transaction(async (tx) => {
      const txRepo = createStockReservationRepository(tx);
      const txStock = createStockRepository(tx);

      if (!(await txRepo.lockMaterial(orgId, materialId))) {
        throw createError(404, 'Item not found', { code: 'MATERIAL_NOT_FOUND' });
      }
      const current = await txRepo.findActive(orgId, materialId, projectId);
      const before = current?.quantity ?? 0;

      if (input.quantity === 0) {
        if (!current) return { id: null, action: 'none' as const, before };
        await txRepo.close(orgId, current.id, 'released', membershipId);
        await txRepo.insertEvent({
          orgId,
          reservationId: current.id,
          action: 'released',
          quantityBefore: before,
          quantityAfter: 0,
          note: input.note ?? null,
          membershipId,
        });
        return { id: null, action: 'released' as const, before };
      }

      if (input.quantity > before) {
        const need = needs.get(materialId) ?? 0;
        if (need === 0) {
          throw createError(400, "This project doesn't need this item", {
            code: 'RESERVATION_NOT_NEEDED',
          });
        }
        if (input.quantity > need) {
          throw createError(
            400,
            `This project needs ${need}. You can't reserve more than that.`,
            { code: 'RESERVATION_EXCEEDS_NEED', need },
          );
        }
        // Read under the lock: a reservation committed a moment ago is already counted. One
        // after the other, because both run on the transaction's single connection.
        const [stock] = await txStock.sumShippableByMaterial(orgId, [materialId]);
        const [heldByOthers] = await txRepo.sumActiveByMaterial(
          orgId,
          [materialId],
          projectId,
        );
        const free = Math.max(0, (stock?.usable ?? 0) - (heldByOthers?.reserved ?? 0));
        if (input.quantity > free) {
          throw createError(
            409,
            `Only ${free} of this item ${free === 1 ? 'is' : 'are'} free to reserve.`,
            { code: 'RESERVATION_EXCEEDS_FREE_STOCK', free },
          );
        }
      }

      // An absent note or hold date leaves the stored one alone; null clears it.
      const note =
        input.note === undefined ? (current?.note ?? null) : input.note || null;
      // A picked day is stored as the end of that day in India; the time is never the person's.
      // The schema has already required one whenever stock is held.
      const holdUntil = input.holdUntil ? endOfIstDay(input.holdUntil) : null;

      if (!current) {
        const row = await txRepo.insert({
          orgId,
          materialId,
          projectId,
          quantity: input.quantity,
          note,
          holdUntil,
          createdByMembershipId: membershipId,
          updatedByMembershipId: membershipId,
        });
        await txRepo.insertEvent({
          orgId,
          reservationId: row.id,
          action: 'reserved',
          quantityBefore: 0,
          quantityAfter: input.quantity,
          note,
          membershipId,
        });
        return { id: row.id, action: 'reserved' as const, before };
      }

      await txRepo.update(orgId, current.id, {
        quantity: input.quantity,
        note,
        holdUntil,
        updatedByMembershipId: membershipId,
      });
      // A note or date change alone moves no stock, so it leaves no quantity event.
      if (input.quantity !== before) {
        await txRepo.insertEvent({
          orgId,
          reservationId: current.id,
          action: input.quantity > before ? 'increased' : 'decreased',
          quantityBefore: before,
          quantityAfter: input.quantity,
          note: input.note ?? null,
          membershipId,
        });
      }
      return {
        id: current.id,
        action:
          input.quantity === before
            ? ('details' as const)
            : input.quantity > before
              ? ('increased' as const)
              : ('decreased' as const),
        before,
      };
    });

    if (result.action !== 'none') {
      log?.info(
        {
          orgId,
          projectId,
          materialId,
          scope: scope.kind,
          action: result.action,
          from: result.before,
          to: input.quantity,
        },
        'stock reservation set',
      );
    }
    return result.id ? getOne(orgId, result.id) : null;
  };

  /**
   * Release a reservation by its id, from the inventory screens. The row is the org's own, so no
   * project gate is needed: releasing only ever gives stock back.
   */
  const release = async (ctx: {
    orgId: string;
    id: string;
    note: string | null;
    membershipId: string;
  }): Promise<void> => {
    const { orgId, id, note, membershipId } = ctx;
    const released = await db.transaction(async (tx) => {
      const txRepo = createStockReservationRepository(tx);
      const row = await txRepo.findById(orgId, id);
      if (!row)
        throw createError(404, 'Reservation not found', {
          code: 'RESERVATION_NOT_FOUND',
        });
      if (row.status !== 'active') {
        throw createError(409, 'This reservation is no longer active', {
          code: 'RESERVATION_NOT_ACTIVE',
        });
      }
      await refuseIfLocked(orgId, row.projectId);
      await txRepo.lockMaterial(orgId, row.materialId);
      const closed = await txRepo.close(orgId, id, 'released', membershipId);
      if (!closed) {
        throw createError(409, 'This reservation is no longer active', {
          code: 'RESERVATION_NOT_ACTIVE',
        });
      }
      await txRepo.insertEvent({
        orgId,
        reservationId: id,
        action: 'released',
        quantityBefore: row.quantity,
        quantityAfter: 0,
        note,
        membershipId,
      });
      return row;
    });
    log?.info(
      {
        orgId,
        reservationId: id,
        projectId: released.projectId,
        materialId: released.materialId,
        from: released.quantity,
      },
      'stock reservation released',
    );
  };

  /** Reservations for the inventory screens: by item, by project, or everything the org holds. */
  const list = async (ctx: {
    orgId: string;
    query: ListReservationsQuery;
    membershipId: string;
  }): Promise<ReservationList> => {
    const { orgId, query, membershipId } = ctx;
    const { rows, total } = await repo.list(orgId, {
      projectId: query.projectId,
      materialId: query.materialId,
      customerOrgId: query.customerOrgId,
      statuses: [...query.status],
      holdBefore: query.holdPassed === 'true' ? new Date() : undefined,
      createdByMembershipId: query.mine === 'true' ? membershipId : undefined,
      limit: query.limit,
      offset: query.offset,
    });
    const itemStock = query.materialId
      ? (await holdsFor(orgId, [query.materialId]))(query.materialId)
      : null;
    return {
      reservations: await present(orgId, rows),
      itemStock: itemStock && {
        usableQty: itemStock.usable,
        reservedQty: itemStock.reserved,
        freeQty: Math.max(0, itemStock.usable - itemStock.reserved),
      },
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  /** One reservation's history, oldest first. */
  const listEvents = async (ctx: {
    orgId: string;
    id: string;
  }): Promise<ReservationEvent[]> => {
    const row = await repo.findById(ctx.orgId, ctx.id);
    if (!row)
      throw createError(404, 'Reservation not found', { code: 'RESERVATION_NOT_FOUND' });
    const events = await repo.listEvents(ctx.orgId, [ctx.id]);
    return events.map(toReservationEvent);
  };

  /** One item's reservation history across every project, newest first. */
  const listEventsForMaterial = async (ctx: {
    orgId: string;
    query: MaterialReservationEventsQuery;
  }): Promise<MaterialReservationEventList> => {
    const { orgId, query } = ctx;
    const { rows, total } = await repo.listEventsForMaterial(orgId, query.materialId, {
      limit: query.limit,
      offset: query.offset,
    });
    return {
      events: rows.map((row) => ({
        ...toReservationEvent(row),
        project: { id: row.projectId, name: row.projectName },
      })),
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  return { setReservation, release, list, listEvents, listEventsForMaterial };
};

export type StockReservationService = ReturnType<typeof createStockReservationService>;

/** Rows released per batch by the nightly expiry; the run loops until a batch comes back short. */
const EXPIRY_BATCH_SIZE = 200;

/**
 * Release every live reservation whose hold date has passed — the nightly expiry's work.
 *
 * ONE TRANSACTION PER RESERVATION, so one row that fails (a lock wait that times out) cannot undo
 * the rest, and no transaction holds item locks for the length of the whole run.
 *
 * SAFE TO RUN TWICE, AND ON EVERY INSTANCE AT ONCE. The release only touches a row still `active`:
 * when two servers reach the same row, or someone released it by hand a moment earlier, the second
 * update matches nothing and writes no history, so no row is released or logged twice.
 *
 * Standalone rather than on the service, because it is the system's job across every org and
 * needs none of the per-request pieces (the project read, the RFQ gate) the service carries.
 */
export const releaseExpiredReservations = async (deps: {
  db: DbClient;
  log?: Logger;
  // Injectable so a test can run at any moment.
  now?: Date;
}): Promise<{ released: number; skipped: number }> => {
  const { db, log } = deps;
  const now = deps.now ?? new Date();
  let released = 0;
  let skipped = 0;
  const items = new Set<string>();
  const projects = new Set<string>();

  for (;;) {
    const due = await createStockReservationRepository(db).listPastHold(
      now,
      EXPIRY_BATCH_SIZE,
    );
    if (due.length === 0) break;

    for (const row of due) {
      const done = await db.transaction(async (tx) => {
        const txRepo = createStockReservationRepository(tx);
        await txRepo.lockMaterial(row.orgId, row.materialId);
        const closed = await txRepo.close(row.orgId, row.id, 'released', null);
        if (!closed) return false;
        await txRepo.insertEvent({
          orgId: row.orgId,
          reservationId: row.id,
          action: 'auto_released',
          quantityBefore: row.quantity,
          quantityAfter: 0,
          // The day the person picked, as they picked it.
          note: row.holdUntil ? `Hold date ${istDate(row.holdUntil)} passed` : null,
          membershipId: null,
        });
        return true;
      });
      if (done) {
        released += 1;
        items.add(row.materialId);
        projects.add(row.projectId);
      } else {
        skipped += 1;
      }
    }
    // A short batch was the last one. A full one may have more behind it; rows released above no
    // longer match, so the next read returns the ones after them.
    if (due.length < EXPIRY_BATCH_SIZE) break;
  }

  if (released > 0 || skipped > 0) {
    log?.info(
      {
        at: now.toISOString(),
        released,
        skipped,
        items: items.size,
        projects: projects.size,
      },
      'released reservations past their hold date',
    );
  }
  return { released, skipped };
};
