import { istDate } from '../fx/index.js';
import type {
  ReservationEventRow,
  ReservationListRow,
} from './stock.reservation.repository.js';
import type { Reservation, ReservationEvent } from './stock.reservation.schema.js';

/**
 * Row -> response mappers for stock reservations. Pure: the item's stock figures are read by the
 * service and handed in, so nothing here fetches.
 */

/** The item's usable stock and how much of it every project holds together. */
export type ItemHold = { usable: number; reserved: number };

/**
 * The moment a hold on the given day ends: the last millisecond of that day in India. What a
 * picked `YYYY-MM-DD` is stored as.
 */
export const endOfIstDay = (day: string): Date => new Date(`${day}T23:59:59.999+05:30`);

/**
 * Whole days from `today` to a hold date, both `YYYY-MM-DD`: 0 on the last day held, negative once
 * it has passed. Calendar arithmetic on the date strings themselves, so no timezone can shift it.
 */
export const daysUntil = (holdDay: string, today: string): number =>
  Math.round(
    (Date.parse(`${holdDay}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
  );

/**
 * Where a live hold stands at `now`: passed (the expiry will release it), and how many days are
 * left counted on India's calendar. Both null-safe for a reservation with no hold.
 */
export const holdStateOf = (
  holdUntil: Date | null,
  now: Date,
): { holdPassed: boolean; expiresInDays: number | null } =>
  holdUntil === null
    ? { holdPassed: false, expiresInDays: null }
    : {
        holdPassed: holdUntil.getTime() < now.getTime(),
        expiresInDays: daysUntil(istDate(holdUntil), istDate(now)),
      };

export const toReservation = (
  row: ReservationListRow,
  hold: ItemHold,
  now: Date,
): Reservation => {
  // What the item's reservations promise beyond its usable stock, charged to this row up to its
  // own size: after a scrap or a count, every holder of the item is short until someone acts.
  const overHeld = Math.max(0, hold.reserved - hold.usable);
  return {
    id: row.id,
    status: row.status,
    quantity: row.quantity,
    holdUntil: row.holdUntil?.toISOString() ?? null,
    ...(row.status === 'active'
      ? holdStateOf(row.holdUntil, now)
      : { holdPassed: false, expiresInDays: null }),
    note: row.note,
    locked: row.locked,
    material: {
      id: row.materialId,
      materialCode: row.materialCode,
      name: row.materialName,
      mpn: row.mpn,
    },
    project: {
      id: row.projectId,
      type: row.projectType,
      name: row.projectName,
      customerOrgId: row.customerOrgId,
      customerName: row.customerName,
      rfqStatus: row.rfqStatus,
    },
    itemStock: {
      usableQty: hold.usable,
      reservedQty: hold.reserved,
      freeQty: Math.max(0, hold.usable - hold.reserved),
    },
    shortQty: row.status === 'active' ? Math.min(row.quantity, overHeld) : 0,
    createdByName: row.createdByName,
    updatedByName: row.updatedByName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    releasedAt: row.releasedAt?.toISOString() ?? null,
  };
};

export const toReservationEvent = (row: ReservationEventRow): ReservationEvent => ({
  id: row.id,
  action: row.action,
  quantityBefore: row.quantityBefore,
  quantityAfter: row.quantityAfter,
  note: row.note,
  byName: row.byName,
  createdAt: row.createdAt.toISOString(),
});
