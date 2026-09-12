import type { PaymentStatus } from '../../shared/constants/constants.js';

/**
 * The settlement state machine — pure (no DB, no dates, no IO), so the rules are unit
 * testable in isolation. CLAUDE.md §3: the "why" (which state a payment/order moves to)
 * lives here; the settlement repository owns the transaction and applies these decisions.
 */

/** What a capture resolves to: skip it (with a reason), or settle with the new order state. */
export type CaptureDecision =
  | { settle: false; reason: 'already_settled' | 'amount_mismatch' }
  | {
      settle: true;
      amountPaid: number;
      // The MONEY axis only (docs/28 §3.1). A capture never moves the lifecycle: an order is
      // closed by inspection of the goods, not by its last rupee (§13.0 I).
      orderPaymentStatus: 'paid' | 'partially_paid';
      fullyPaid: boolean;
    };

/**
 * Decide the effect of a capture. Idempotent by construction: an already-captured payment
 * settles to nothing. A capture whose amount doesn't match what we billed is refused
 * (`amount_mismatch`) rather than silently accepted — the caller alerts. Otherwise the
 * installment's amount is credited to the order, whose PAYMENT status becomes `paid` once the
 * running total reaches the order total, else `partially_paid`. The order's lifecycle is not
 * this function's business.
 *
 * `capturedAmount` is what the provider reports it captured (minor units), or null when the
 * source doesn't carry an amount — in which case the check is skipped.
 */
export const decideCapture = (
  payment: { status: PaymentStatus; amount: number },
  order: { amountPaid: number; totalAmount: number },
  installment: { amount: number },
  capturedAmount: number | null,
): CaptureDecision => {
  if (payment.status === 'captured') return { settle: false, reason: 'already_settled' };
  if (capturedAmount !== null && capturedAmount !== payment.amount) {
    return { settle: false, reason: 'amount_mismatch' };
  }
  const amountPaid = order.amountPaid + installment.amount;
  const fullyPaid = amountPaid >= order.totalAmount;
  return {
    settle: true,
    amountPaid,
    orderPaymentStatus: fullyPaid ? 'paid' : 'partially_paid',
    fullyPaid,
  };
};

/** Only advance a not-yet-captured payment to `authorized` (never move it backward). */
export const decideAuthorize = (payment: { status: PaymentStatus }): boolean =>
  payment.status !== 'captured';
