import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import type { PaymentRow } from '../../db/schema/index.js';
import type { PaymentProvider as PaymentProviderName } from '../../shared/constants/constants.js';
import {
  createInvoiceRepository,
  type InvoiceRepository,
} from './payment.invoice.repository.js';
import {
  createNumberingRepository,
  type NumberingRepository,
} from './payment.numbering.repository.js';
import {
  createOrderRepository,
  type OrderRepository,
} from './payment.order.repository.js';
import { createPaymentRepository, type PaymentRepository } from './payment.repository.js';
import { decideAuthorize, decideCapture } from './payment.settlement.rules.js';
import { financialYear } from '../../shared/helpers/document-series.js';
import type { ProviderPayment, WebhookEvent } from './providers/index.js';

/**
 * The settlement transaction (docs/12 §5.2, Phase 4). Following the house convention that
 * transactions live in the repository layer, this OWNS the atomic advance of a payment.
 *
 * Two entry points drive the SAME state transitions:
 *   - `recordAndApply` — the webhook path: record the event (`dedupe_key`) AND advance
 *     state in one tx, so a crash rolls both back and the provider's retry reprocesses.
 *   - `reconcile` — the verify path: given the provider's authoritative payment (from
 *     fetchPayment), advance state directly. There's no delivery to dedupe; idempotency
 *     comes from the status guards in the apply helpers (a captured payment re-applied is a
 *     no-op), so verify and the webhook can both run without double-settling.
 *
 * No logging or provider calls happen here — callers react to the returned OUTCOME.
 */

/** What a settlement resolved to — the caller logs + acts on this. */
export type SettlementOutcome =
  | { kind: 'deduped' } // duplicate delivery — already processed
  | { kind: 'unknown' } // recorded for audit, but no payment we can map
  | { kind: 'ignored' } // an event type we don't act on
  | { kind: 'noop' } // already in the target state
  | { kind: 'amount_mismatch' } // provider captured a different amount than we billed
  | { kind: 'captured'; fullyPaid: boolean }
  | {
      kind: 'authorized';
      capture: { providerPaymentId: string; amount: number; currency: string } | null;
    }
  | { kind: 'failed' };

/** The fields a transition needs, shared by a webhook event and a fetched provider payment. */
type SettlementSource = Pick<
  WebhookEvent,
  'providerPaymentId' | 'method' | 'errorCode' | 'errorDescription' | 'amount'
>;

export const createSettlementRepository = (db: DbClient) => ({
  /**
   * Webhook path: record the event once (idempotency gate), map it to our payment, and
   * apply the transition for its type — all in one transaction.
   */
  recordAndApply: async (
    event: WebhookEvent,
    providerName: PaymentProviderName,
  ): Promise<SettlementOutcome> =>
    db.transaction(async (tx) => {
      const paymentRepo = createPaymentRepository(tx);
      const orderRepo = createOrderRepository(tx);
      const invoiceRepo = createInvoiceRepository(tx);
      const numbering = createNumberingRepository(tx);

      // Attribute the event: prefer the provider payment id, fall back to the order id we
      // created at checkout (an `authorized` event may precede a stored payment id).
      const payment =
        (event.providerPaymentId
          ? await paymentRepo.findByProviderPaymentId(event.providerPaymentId)
          : undefined) ??
        (event.providerOrderId
          ? await paymentRepo.findByProviderOrderId(event.providerOrderId)
          : undefined);

      // Idempotency gate: a duplicate `dedupe_key` inserts nothing and stops here.
      const fresh = await paymentRepo.recordEvent({
        paymentId: payment?.id ?? null,
        provider: providerName,
        dedupeKey: event.dedupeKey,
        eventType: event.eventType,
        signatureVerified: true,
        rawPayload: event.raw,
      });
      if (!fresh) return { kind: 'deduped' };
      if (!payment) return { kind: 'unknown' };

      switch (event.eventType) {
        case 'payment.captured':
          return applyCaptured(
            paymentRepo,
            orderRepo,
            invoiceRepo,
            numbering,
            payment,
            event,
          );
        case 'payment.authorized':
          return applyAuthorized(paymentRepo, payment, event);
        case 'payment.failed':
          await applyFailed(paymentRepo, payment, event);
          return { kind: 'failed' };
        default:
          return { kind: 'ignored' };
      }
    }),

  /**
   * Verify path: advance the payment to match the provider's authoritative status (from
   * fetchPayment), in one transaction. Re-reads inside the tx so a racing webhook wins;
   * the apply helpers' status guards make it idempotent. Verify never triggers a capture
   * itself — that stays with the webhook path — so `authorized` here carries no capture.
   */
  reconcile: async (
    payment: PaymentRow,
    provider: ProviderPayment,
  ): Promise<SettlementOutcome> =>
    db.transaction(async (tx) => {
      const paymentRepo = createPaymentRepository(tx);
      const orderRepo = createOrderRepository(tx);
      const invoiceRepo = createInvoiceRepository(tx);
      const numbering = createNumberingRepository(tx);
      const fresh = (await paymentRepo.findById(payment.orgId, payment.id)) ?? payment;

      switch (provider.status) {
        case 'captured':
          return applyCaptured(
            paymentRepo,
            orderRepo,
            invoiceRepo,
            numbering,
            fresh,
            provider,
          );
        case 'failed':
          await applyFailed(paymentRepo, fresh, provider);
          return { kind: 'failed' };
        case 'authorized':
          await paymentRepo.markAuthorizedIfPending(fresh.id, provider.providerPaymentId);
          return { kind: 'authorized', capture: null };
        default:
          // 'created' / 'refunded' — nothing for verify to advance.
          return { kind: 'noop' };
      }
    }),
});

export type SettlementRepository = ReturnType<typeof createSettlementRepository>;

/**
 * A payment settled. Read the current order/installment, let the pure state machine decide
 * the effect, then apply it: mark the payment captured, its installment paid, credit the
 * order, and mint the payment receipt — all in one tx. PHASE 2: when the order becomes fully
 * paid, issue the tax invoice and hand the paid lines to fulfilment (dispatched after commit).
 */
const applyCaptured = async (
  paymentRepo: PaymentRepository,
  orderRepo: OrderRepository,
  invoiceRepo: InvoiceRepository,
  numbering: NumberingRepository,
  payment: PaymentRow,
  src: SettlementSource,
): Promise<SettlementOutcome> => {
  // Lock the order row FIRST. This serializes every capture on this order, which both
  // prevents a lost update on amount_paid (concurrent captures of different installments)
  // and — since a payment's captures all lock its order — makes the payment re-read below
  // authoritative, closing a verify/webhook double-settle race.
  const order = await orderRepo.findByIdForUpdate(payment.orgId, payment.orderId);
  const installment = await orderRepo.findInstallment(payment.installmentId);
  if (!order || !installment) {
    // The payment references rows that must exist — a broken invariant, not a user error.
    throw createError(500, 'Payment references a missing order/installment');
  }
  const current = (await paymentRepo.findById(payment.orgId, payment.id)) ?? payment;

  const decision = decideCapture(current, order, installment, src.amount);
  if (!decision.settle) {
    return decision.reason === 'amount_mismatch'
      ? { kind: 'amount_mismatch' }
      : { kind: 'noop' };
  }

  const capturedAt = new Date();
  const method = src.method ?? payment.method;
  await paymentRepo.updatePayment(payment.id, {
    status: 'captured',
    providerPaymentId: src.providerPaymentId ?? payment.providerPaymentId,
    method,
    capturedAt,
  });
  await orderRepo.updateInstallment(payment.installmentId, {
    status: 'paid',
    settledPaymentId: payment.id,
  });
  await orderRepo.updateOrder(order.id, {
    amountPaid: decision.amountPaid,
    // Money only. The lifecycle stays `open`: paying the last installment no longer ends the
    // order, because closing now depends on the goods being received (docs/28 §13.0 I).
    paymentStatus: decision.orderPaymentStatus,
  });

  // Payment receipt — one per captured payment, minted in the SAME tx so it commits with the
  // settlement (a rollback releases both the state advance and the receipt number). Idempotent
  // on the unique payment_id: the verify path and the webhook can both reach here, but the
  // decideCapture guard + the order row lock make this the single settling pass, and the
  // onConflictDoNothing is the backstop. Currency copies the payment's (never defaulted).
  const series = financialYear(capturedAt);
  const receiptNumber = (
    await numbering.allocate({ kind: 'receipt', series, prefix: `RCT/${series}/` })
  ).number;
  await invoiceRepo.insertReceipt({
    orgId: payment.orgId,
    paymentId: payment.id,
    orderId: order.id,
    installmentId: payment.installmentId,
    receiptNumber,
    amount: payment.amount,
    currency: payment.currency,
    method,
    receivedAt: capturedAt,
  });

  return { kind: 'captured', fullyPaid: decision.fullyPaid };

  /* --- PAYMENTS PHASE 2 (tax invoice / fulfilment) — re-enable later ---
  // When `fullyPaid`, issue the tax invoice once (guard on an existing tax_invoice) from the
  // order's frozen lines (`orderRepo.findItems(order.id)` -> toInvoiceItemDraft), then return
  // { kind: 'captured', fullyPaid, items } so the caller can dispatch fulfilment.
  --- end PHASE 2 --- */
};

/**
 * A payment authorized but not yet captured (accounts without auto-capture). Mark it
 * authorized; the actual capture is an external call the caller makes after the tx commits.
 */
const applyAuthorized = async (
  paymentRepo: PaymentRepository,
  payment: PaymentRow,
  src: SettlementSource,
): Promise<SettlementOutcome> => {
  if (!decideAuthorize(payment)) return { kind: 'noop' }; // already past this point
  const providerPaymentId = src.providerPaymentId ?? payment.providerPaymentId;
  await paymentRepo.updatePayment(payment.id, {
    status: 'authorized',
    providerPaymentId,
    method: src.method,
  });
  return {
    kind: 'authorized',
    capture: providerPaymentId
      ? { providerPaymentId, amount: payment.amount, currency: payment.currency }
      : null,
  };
};

/** A payment failed. Record the provider's reason; the order stays open for a retry. */
const applyFailed = async (
  paymentRepo: PaymentRepository,
  payment: PaymentRow,
  src: SettlementSource,
): Promise<void> => {
  await paymentRepo.updatePayment(payment.id, {
    status: 'failed',
    providerPaymentId: src.providerPaymentId ?? payment.providerPaymentId,
    errorCode: src.errorCode,
    errorDescription: src.errorDescription,
  });
};
