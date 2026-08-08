import type { PaymentStatus } from '../../shared/constants/constants.js';

/**
 * A payment in one of these statuses is still "live" — not yet captured, failed, or
 * cancelled. This is the set the partial-unique index guards (at most one such payment
 * per installment), so an in-flight payment is reused rather than a second one created.
 * Keep in sync with the index in db/schema/payments.ts.
 */
export const NON_TERMINAL_PAYMENT_STATUSES = [
  'created',
  'pending',
  'authorized',
] as const satisfies readonly PaymentStatus[];
