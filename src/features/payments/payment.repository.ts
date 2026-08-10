import { and, desc, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  paymentEvents,
  payments,
  // refunds, // PHASE 2
  type PaymentRow,
  // type RefundRow, // PHASE 2
} from '../../db/schema/index.js';
import type { PaymentStatus } from '../../shared/constants/constants.js';
import { NON_TERMINAL_PAYMENT_STATUSES } from './payment.constants.js';

/**
 * Money-plane data access: payments, the webhook event log, and refunds. The only place
 * these tables are written. `recordEvent` is the idempotency gate — a duplicate webhook
 * (unique `dedupe_key`) inserts nothing and reports "already seen".
 */
export const createPaymentRepository = (db: DbClient) => ({
  insertPayment: async (values: typeof payments.$inferInsert): Promise<PaymentRow> => {
    const [row] = await db.orm.insert(payments).values(values).returning();
    return row;
  },

  findById: async (orgId: string, id: string): Promise<PaymentRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(payments)
      .where(and(eq(payments.id, id), eq(payments.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** The existing NON-TERMINAL payment for an installment, if any — reused instead of
   *  creating a second one (double-payment guard on the read path). */
  findActiveForInstallment: async (
    installmentId: string,
  ): Promise<PaymentRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.installmentId, installmentId),
          inArray(payments.status, [...NON_TERMINAL_PAYMENT_STATUSES]),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** All payments for an order, newest first (the per-project payment history). */
  findByOrder: async (orderId: string): Promise<PaymentRow[]> =>
    db.orm
      .select()
      .from(payments)
      .where(eq(payments.orderId, orderId))
      .orderBy(desc(payments.createdAt)),

  findByProviderOrderId: async (
    providerOrderId: string,
  ): Promise<PaymentRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(payments)
      .where(eq(payments.providerOrderId, providerOrderId))
      .limit(1);
    return rows[0];
  },

  findByProviderPaymentId: async (
    providerPaymentId: string,
  ): Promise<PaymentRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(payments)
      .where(eq(payments.providerPaymentId, providerPaymentId))
      .limit(1);
    return rows[0];
  },

  /** The payment created under a given idempotency key, if any (checkout replay guard). */
  findByIdempotencyKey: async (key: string): Promise<PaymentRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(payments)
      .where(eq(payments.idempotencyKey, key))
      .limit(1);
    return rows[0];
  },

  /**
   * Non-terminal payments that have a provider payment id and haven't changed since
   * `before` — the reconciliation sweep re-checks each against the provider (fetchPayment).
   * A payment still `created` (no provider payment id) is left to order expiry instead.
   */
  findStuckPayments: async (before: Date, limit = 100): Promise<PaymentRow[]> =>
    db.orm
      .select()
      .from(payments)
      .where(
        and(
          inArray(payments.status, [...NON_TERMINAL_PAYMENT_STATUSES]),
          isNotNull(payments.providerPaymentId),
          lt(payments.updatedAt, before),
        ),
      )
      .limit(limit),

  updatePayment: async (
    id: string,
    patch: Partial<typeof payments.$inferInsert>,
  ): Promise<PaymentRow> => {
    const [row] = await db.orm
      .update(payments)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(payments.id, id))
      .returning();
    return row;
  },

  /**
   * Optimistic verify nudge, done atomically: move a still-early payment to `authorized`
   * ONLY if it's currently `created`/`pending`. The status predicate lives in the WHERE
   * clause, so a webhook that settled the payment (captured/failed) between the caller's
   * read and this write can't be clobbered — the update simply matches no row and returns
   * undefined. `providerPaymentId` is filled in only if not already set. See docs/12 §5.2.
   */
  markAuthorizedIfPending: async (
    id: string,
    providerPaymentId: string,
  ): Promise<PaymentRow | undefined> => {
    const [row] = await db.orm
      .update(payments)
      .set({
        status: 'authorized',
        providerPaymentId: sql`coalesce(${payments.providerPaymentId}, ${providerPaymentId})`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(payments.id, id),
          inArray(payments.status, ['created', 'pending'] as PaymentStatus[]),
        ),
      )
      .returning();
    return row;
  },

  /**
   * Record a webhook event idempotently. Returns true if it was NEW (process it), false
   * if a duplicate (unique `dedupe_key`) — the caller then stops.
   */
  recordEvent: async (values: typeof paymentEvents.$inferInsert): Promise<boolean> => {
    const rows = await db.orm
      .insert(paymentEvents)
      .values(values)
      .onConflictDoNothing({ target: paymentEvents.dedupeKey })
      .returning({ id: paymentEvents.id });
    return rows.length > 0;
  },

  /* --- PAYMENTS PHASE 2 (refunds) — re-enable later ---
  insertRefund: async (values: typeof refunds.$inferInsert): Promise<RefundRow> => {
    const [row] = await db.orm.insert(refunds).values(values).returning();
    return row;
  },

  updateRefund: async (
    id: string,
    patch: Partial<typeof refunds.$inferInsert>,
  ): Promise<RefundRow> => {
    const [row] = await db.orm
      .update(refunds)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(refunds.id, id))
      .returning();
    return row;
  },
  --- end PHASE 2 --- */
});

export type PaymentRepository = ReturnType<typeof createPaymentRepository>;
