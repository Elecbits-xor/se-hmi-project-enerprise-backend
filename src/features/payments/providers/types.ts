import type { PaymentProvider as PaymentProviderName } from '../../../shared/constants/constants.js';

/**
 * The payment-provider seam — like `DbClient` hides Drizzle, this hides Razorpay behind
 * a normalized interface so the payment core never learns provider specifics and a new
 * provider is one new file. All amounts are integer minor units (paise); the core owns
 * the DB, this owns the provider HTTP + signatures only.
 */

/** Create-order input. `amount` is a positive integer in minor units (providers set
 *  their own minimum, e.g. Razorpay ≥ 100 paise); `receipt` is our own reference and
 *  MUST be ≤ 40 chars (Razorpay limit); `idempotencyKey` guards against a duplicate
 *  order when the create call is retried after a timeout. */
export interface CreateOrderInput {
  amount: number;
  currency: string;
  receipt: string;
  notes?: Record<string, string>;
  idempotencyKey: string;
}

/** A provider payment, normalized (used by verify + reconciliation). */
export interface ProviderPayment {
  providerPaymentId: string;
  providerOrderId: string | null;
  status: 'created' | 'authorized' | 'captured' | 'failed' | 'refunded';
  amount: number;
  currency: string;
  method: string | null;
  capturedAt: Date | null;
  errorCode: string | null;
  errorDescription: string | null;
}

// --- PAYMENTS PHASE 2 (refunds) — re-enable later ---
// A provider refund, normalized.
// export interface ProviderRefund {
//   providerRefundId: string;
//   status: 'created' | 'processed' | 'failed';
//   amount: number;
// }
// --- end PHASE 2 ---

/**
 * A verified webhook, normalized to what the core needs to advance state. The provider
 * knows the raw shape; the core only sees this. `dedupeKey` makes duplicate deliveries a
 * no-op insert into `payment_events`.
 */
export interface WebhookEvent {
  eventType: string; // provider's event name, e.g. 'payment.captured'
  dedupeKey: string;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  providerRefundId: string | null;
  status: string | null;
  method: string | null;
  amount: number | null;
  errorCode: string | null;
  errorDescription: string | null;
  raw: unknown;
}

export interface PaymentProvider {
  readonly name: PaymentProviderName;
  /** Whether the provider's keys are configured (else the caller 503s / skips). */
  isConfigured(): boolean;
  /** Create a provider order; returns its id. Throws on a hard failure. */
  createOrder(input: CreateOrderInput): Promise<{ providerOrderId: string }>;
  /** Verify the browser success-callback signature (HMAC of order|payment). */
  verifyCallbackSignature(input: {
    providerOrderId: string;
    providerPaymentId: string;
    signature: string;
  }): boolean;
  /** Verify a webhook's signature against the RAW request body. */
  verifyWebhookSignature(rawBody: string, signature: string): boolean;
  /** Parse an already-signature-verified webhook body into a normalized event.
   *  `eventId` is the provider's stable per-event id (Razorpay `X-Razorpay-Event-Id`
   *  header) — preferred as the dedupe key when available. */
  parseWebhookEvent(rawBody: string, eventId?: string): WebhookEvent;
  /** Fetch a payment (reconciliation / verify confirmation). */
  fetchPayment(providerPaymentId: string): Promise<ProviderPayment>;
  /** Capture an AUTHORIZED payment (for accounts not on auto-capture). Amount + currency
   *  are required by Razorpay. Call only when the payment is `authorized` — capturing an
   *  already-captured payment is a provider error, so the service gates on status. */
  capture(input: {
    providerPaymentId: string;
    amount: number;
    currency: string;
  }): Promise<ProviderPayment>;
  // --- PAYMENTS PHASE 2 (refunds) — re-enable later ---
  // Issue a refund of `amount` (minor units) against a captured payment.
  // refund(input: {
  //   providerPaymentId: string;
  //   amount: number;
  //   idempotencyKey: string;
  // }): Promise<ProviderRefund>;
}
