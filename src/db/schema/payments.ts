import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { paymentProvider, paymentStatus } from './enums.js';
// import { DEFAULT_PAYMENT_CURRENCY } from '../../shared/constants/constants.js'; // PHASE 2 (refunds)
// import { refundStatus } from './enums.js'; // PHASE 2 (refunds)
import { organizations } from './identity.js';
import { orderInstallments, orders } from './orders.js';

/**
 * The money plane (see docs/12 §4.6–4.8), provider-agnostic behind the PaymentProvider
 * seam. A payment settles exactly one installment; the webhook is the authoritative
 * source of truth and payment_events makes it idempotent. Money is integer paise.
 */

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }), // denormalized for scoping
    installmentId: uuid('installment_id')
      .notNull()
      .references(() => orderInstallments.id, { onDelete: 'cascade' }), // the true payable
    provider: paymentProvider('provider').notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull(), // = the installment's amount
    currency: char('currency', { length: 3 }).notNull(), // copied from the order — never defaulted here
    status: paymentStatus('status').notNull().default('created'),
    providerOrderId: text('provider_order_id').unique(), // Razorpay order id
    providerPaymentId: text('provider_payment_id').unique(), // set on success
    idempotencyKey: text('idempotency_key').notNull().unique(), // dedupes checkout creation
    method: text('method'), // card/upi/netbanking (from webhook)
    errorCode: text('error_code'),
    errorDescription: text('error_description'),
    amountRefunded: bigint('amount_refunded', { mode: 'number' }).notNull().default(0),
    capturedAt: timestamp('captured_at', { withTimezone: true }), // when money was captured
    notes: jsonb('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_payments_order').on(t.orderId),
    // At most one NON-TERMINAL payment per installment — the structural guard against
    // double payment. Different installments of an order may each have a live payment,
    // but one installment can't be paid twice.
    uniqueIndex('uq_active_payment_per_installment')
      .on(t.installmentId)
      .where(sql`${t.status} in ('created', 'pending', 'authorized')`),
  ],
);

/**
 * payment_events — every provider webhook/callback, append-only. `dedupe_key` is unique
 * so a retried/duplicate webhook (Razorpay delivers at-least-once) is a no-op insert.
 * The audit trail and the idempotency mechanism in one.
 */
export const paymentEvents = pgTable(
  'payment_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'cascade' }),
    provider: paymentProvider('provider').notNull(),
    dedupeKey: text('dedupe_key').notNull().unique(),
    eventType: text('event_type').notNull(), // payment.captured, payment.failed, refund.processed…
    signatureVerified: boolean('signature_verified').notNull().default(false),
    rawPayload: jsonb('raw_payload'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_payment_events_payment').on(t.paymentId)],
);

/* --- PAYMENTS PHASE 2 (refunds) — re-enable later ---
export const refunds = pgTable(
  'refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }), // tenant scope
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    providerRefundId: text('provider_refund_id').unique(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull().default(DEFAULT_PAYMENT_CURRENCY),
    status: refundStatus('status').notNull().default('created'),
    reason: text('reason'),
    creditNoteId: uuid('credit_note_id'), // soft ref to credit_notes.id (avoids a cycle)
    notes: jsonb('notes'),
    processedAt: timestamp('processed_at', { withTimezone: true }), // when the refund completed
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_refunds_payment').on(t.paymentId)],
);
--- end PHASE 2 --- */

export type PaymentRow = typeof payments.$inferSelect;
export type PaymentEventRow = typeof paymentEvents.$inferSelect;
// export type RefundRow = typeof refunds.$inferSelect; // PHASE 2
