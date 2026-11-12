import {
  PROJECT_TYPES,
  RFQ_RECIPIENT_STATUSES,
  STOCK_RESERVATION_ACTIONS,
  STOCK_RESERVATION_STATUSES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Request and response schemas for stock reservations: a quantity of one item set aside, by hand,
 * for one project. A soft hold — no reel or bin is chosen — so every figure here is a count of
 * the item in its base unit.
 */

// --- Requests ---------------------------------------------------------------

/**
 * Set how much of an item is held for a project. One call for create, change and release: the
 * screen sends the number it wants and the server works out which it was. Zero releases.
 */
export const setReservationSchema = z
  .object({
    quantity: z.number().int().min(0),
    note: z.string().trim().max(500).nullable().optional(),
    // The last DAY it is held, as the person picks it. Stored as the end of that day in India;
    // the nightly expiry releases it after. Required to hold anything, so no reservation can sit
    // on stock forever; a release (quantity 0) needs none.
    holdUntil: z.string().date().nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.quantity > 0 && !value.holdUntil) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['holdUntil'],
        message: 'Choose the last day to hold this stock',
      });
    }
  });

/** Release by id, from the inventory screens. The note lands on the history row. */
export const releaseReservationSchema = z
  .object({ note: z.string().trim().max(500).nullable().optional() })
  .strict();

export const listReservationsQuerySchema = z
  .object({
    projectId: z.string().uuid().optional(),
    materialId: z.string().uuid().optional(),
    customerOrgId: z.string().uuid().optional(),
    // Repeatable. Absent means the live ones only, which is what every screen starts on.
    status: z
      .union([
        z.enum(STOCK_RESERVATION_STATUSES),
        z.array(z.enum(STOCK_RESERVATION_STATUSES)),
      ])
      .optional()
      .transform((value) =>
        value === undefined
          ? (['active'] as const)
          : Array.isArray(value)
            ? value
            : [value],
      ),
    holdPassed: z.enum(['true', 'false']).optional(),
    mine: z.enum(['true', 'false']).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

// --- Responses --------------------------------------------------------------

export const reservationEventSchema = z
  .object({
    id: z.string().uuid(),
    action: z.enum(STOCK_RESERVATION_ACTIONS),
    quantityBefore: z.number().int(),
    quantityAfter: z.number().int(),
    note: z.string().nullable(),
    /** Null for a change the system made, or a member since removed. */
    byName: z.string().nullable(),
    createdAt: z.string().datetime(),
  })
  .openapi('StockReservationEvent');

/**
 * Where the item stands for the org as a whole, so a screen can say "held 400, but only 300
 * usable" without a second read.
 */
const itemStockSchema = z.object({
  /** Quality-cleared, in date and unblocked: what can ship. */
  usableQty: z.number().int(),
  /** Held for every project together. */
  reservedQty: z.number().int(),
  /** usable − reserved, never below zero: what a new reservation could still take. */
  freeQty: z.number().int(),
});

export const reservationSchema = z
  .object({
    id: z.string().uuid(),
    status: z.enum(STOCK_RESERVATION_STATUSES),
    quantity: z.number().int(),
    /** When the hold ends: the end of the picked day in India (23:59:59.999 IST), as a timestamp. */
    holdUntil: z.string().datetime().nullable(),
    /**
     * True once `holdUntil` is behind today: the nightly expiry releases it at 00:05 IST, so this is
     * only seen between midnight and that run, or when a run was missed.
     */
    holdPassed: z.boolean(),
    /** Days left until the hold date (0 = the last day held); null with no date or not active. */
    expiresInDays: z.number().int().nullable(),
    note: z.string().nullable(),
    /**
     * The customer accepted this vendor's quote and the order is still live: the reservation is
     * fixed — no edit, no release — and the nightly expiry skips it.
     */
    locked: z.boolean(),
    material: z.object({
      id: z.string().uuid(),
      materialCode: z.string(),
      name: z.string(),
      mpn: z.string().nullable(),
    }),
    project: z.object({
      id: z.string().uuid(),
      type: z.enum(PROJECT_TYPES),
      name: z.string(),
      customerOrgId: z.string().uuid(),
      customerName: z.string(),
      /** This vendor's RFQ status on the project; null if it is no longer shared. */
      rfqStatus: z.enum(RFQ_RECIPIENT_STATUSES).nullable(),
    }),
    itemStock: itemStockSchema,
    /**
     * How much this reservation is short of: the part of what the item's reservations hold that
     * its usable stock no longer covers (after a scrap, an expiry or a count). Zero when covered.
     */
    shortQty: z.number().int(),
    createdByName: z.string().nullable(),
    updatedByName: z.string().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    releasedAt: z.string().datetime().nullable(),
  })
  .openapi('StockReservation');

export const reservationListSchema = z
  .object({
    reservations: z.array(reservationSchema),
    /**
     * The item's own figures when the list is filtered to one item, even when nothing is
     * reserved — what the part page's header shows. Null otherwise.
     */
    itemStock: itemStockSchema.nullable(),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('StockReservationList');

/** What a set call left behind: the live row, or null when it released (or there was none). */
export const setReservationResultSchema = z
  .object({
    reservation: reservationSchema.nullable(),
  })
  .openapi('StockReservationSetResult');

export const reservationEventListSchema = z
  .object({ events: z.array(reservationEventSchema) })
  .openapi('StockReservationEventList');

export type SetReservationInput = z.infer<typeof setReservationSchema>;
export type ReleaseReservationInput = z.infer<typeof releaseReservationSchema>;
export type ListReservationsQuery = z.infer<typeof listReservationsQuerySchema>;
export type Reservation = z.infer<typeof reservationSchema>;
export type ReservationList = z.infer<typeof reservationListSchema>;
export type ReservationEvent = z.infer<typeof reservationEventSchema>;

/** One item's reservation history, newest first. */
export const materialReservationEventsQuerySchema = z
  .object({
    materialId: z.string().uuid(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

export const materialReservationEventListSchema = z
  .object({
    events: z.array(
      reservationEventSchema.extend({
        project: z.object({ id: z.string().uuid(), name: z.string() }),
      }),
    ),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('StockReservationItemHistory');

export type MaterialReservationEventsQuery = z.infer<
  typeof materialReservationEventsQuerySchema
>;
export type MaterialReservationEventList = z.infer<
  typeof materialReservationEventListSchema
>;
