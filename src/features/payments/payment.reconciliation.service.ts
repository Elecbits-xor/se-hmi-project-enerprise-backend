import { logger } from '../../config/logger.js';
import type { DbClient } from '../../db/client.js';
import { createOrderRepository } from './payment.order.repository.js';
import { createPaymentRepository } from './payment.repository.js';
import { createSettlementRepository } from './payment.settlement.repository.js';
import type { PaymentProvider } from './providers/index.js';

/**
 * Reconciliation — the safety net for the gaps the happy path can leave: a payment whose
 * settling webhook never arrived (webhook misconfigured / dropped), and an unpaid order that
 * has passed its expiry. Provider-authoritative and idempotent: each stuck payment is
 * re-read from the provider (fetchPayment) and run through the SAME settlement path as
 * verify/webhook, so a payment that already settled is a no-op. Driven by a periodic worker.
 *
 * SCAFFOLD — deliberately minimal, to be hardened later:
 *   - Only payments that reached a provider payment id are reconcilable here; one still
 *     `created` (the user never paid) is handled by order expiry instead.
 *   - An authorized-but-uncaptured payment (manual-capture path, where our capture() at
 *     webhook time failed) is captured here before settling.
 *   - Order expiry cancels nothing downstream yet (no provider order cancel / payment
 *     cancel); it only flips the order to `expired`.
 */
export const createReconciliationService = (deps: {
  db: DbClient;
  provider: PaymentProvider;
}) => {
  const { db, provider } = deps;
  const paymentRepo = createPaymentRepository(db);
  const orderRepo = createOrderRepository(db);
  const settlement = createSettlementRepository(db);

  /** Re-check payments stuck non-terminal past `staleMinutes` against the provider. */
  const reconcileStuckPayments = async (staleMinutes: number): Promise<number> => {
    const before = new Date(Date.now() - staleMinutes * 60_000);
    const stuck = await paymentRepo.findStuckPayments(before);
    let reconciled = 0;
    for (const payment of stuck) {
      if (!payment.providerPaymentId) continue; // nothing to fetch yet
      try {
        let providerPayment = await provider.fetchPayment(payment.providerPaymentId);
        // Manual-capture path: authorized (funds held) but never captured — capture it now,
        // then settle from the result. Idempotent enough: if it was captured in the
        // meantime, capture() throws and the next sweep re-reads it as captured and settles.
        if (providerPayment.status === 'authorized') {
          providerPayment = await provider.capture({
            providerPaymentId: payment.providerPaymentId,
            amount: payment.amount,
            currency: payment.currency,
          });
        }
        const outcome = await settlement.reconcile(payment, providerPayment);
        if (outcome.kind !== 'noop') {
          reconciled += 1;
          logger.info(
            { paymentId: payment.id, outcome: outcome.kind },
            'reconciled stuck payment',
          );
        }
      } catch (err) {
        // One bad payment must not stop the sweep — log and move on.
        logger.error({ paymentId: payment.id, err }, 'reconcile stuck payment failed');
      }
    }
    return reconciled;
  };

  /** Flip unpaid orders past their expiry to `expired`. */
  const expireOrders = async (): Promise<number> => {
    const expirable = await orderRepo.findExpirableOrders(new Date());
    for (const order of expirable) {
      await orderRepo.updateOrder(order.id, { status: 'expired' });
    }
    if (expirable.length > 0) {
      logger.info({ count: expirable.length }, 'expired unpaid orders');
    }
    return expirable.length;
  };

  return { reconcileStuckPayments, expireOrders };
};

export type ReconciliationService = ReturnType<typeof createReconciliationService>;
