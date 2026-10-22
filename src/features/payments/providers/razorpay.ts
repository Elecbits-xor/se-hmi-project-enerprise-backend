import { createHmac, timingSafeEqual } from 'node:crypto';
import createError from 'http-errors';
import { env } from '../../../config/env.js';
import { logger } from '../../../config/logger.js';
import type {
  CreateOrderInput,
  PaymentProvider,
  ProviderPayment,
  // ProviderRefund, // PHASE 2 (refunds)
  WebhookEvent,
} from './types.js';

/**
 * Razorpay implementation of the PaymentProvider seam. Raw REST (basic auth) + node
 * crypto for signatures — no SDK dependency, consistent with the other API clients.
 * Amounts are paise throughout. Signature checks are constant-time.
 */

const RAZORPAY_BASE = 'https://api.razorpay.com/v1';
const REQUEST_TIMEOUT_MS = 20_000;

/** Constant-time hex-string compare that can't throw on a length mismatch. */
const safeEqualHex = (a: string, b: string): boolean => {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};

const hmacHex = (secret: string, payload: string): string =>
  createHmac('sha256', secret).update(payload).digest('hex');

/** Map Razorpay's payment status onto our normalized set. */
const toProviderStatus = (s: string): ProviderPayment['status'] =>
  s === 'authorized' || s === 'captured' || s === 'failed' || s === 'refunded'
    ? s
    : 'created';

// --- PAYMENTS PHASE 2 (refunds) — re-enable later ---
// Map Razorpay's refund status (pending/processed/failed) onto ours.
// const toRefundStatus = (s: string): ProviderRefund['status'] =>
//   s === 'processed' || s === 'failed' ? s : 'created';
// --- end PHASE 2 ---

interface RzpPayment {
  id: string;
  order_id?: string | null;
  status?: string;
  amount?: number;
  currency?: string;
  method?: string | null;
  error_code?: string | null;
  error_description?: string | null;
}

/** Normalize a Razorpay payment entity (shared by fetch + capture). */
const toProviderPayment = (p: RzpPayment): ProviderPayment => ({
  providerPaymentId: p.id,
  providerOrderId: p.order_id ?? null,
  status: toProviderStatus(p.status ?? 'created'),
  amount: p.amount ?? 0,
  currency: p.currency ?? '',
  method: p.method ?? null,
  capturedAt: null, // capture time is taken from the webhook, not this snapshot
  errorCode: p.error_code ?? null,
  errorDescription: p.error_description ?? null,
});

export const createRazorpayProvider = (): PaymentProvider => {
  const { keyId, keySecret, webhookSecret } = env.razorpay;

  const authHeader = (): string =>
    `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;

  /** Authenticated Razorpay REST call. Throws a 502 on a hard failure. */
  const call = async <T>(
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<T> => {
    if (!keyId || !keySecret) {
      throw createError(500, 'Razorpay is not configured', {
        code: 'RAZORPAY_UNCONFIGURED',
      });
    }
    let res: Response;
    try {
      res = await fetch(`${RAZORPAY_BASE}${path}`, {
        method,
        headers: {
          authorization: authHeader(),
          'content-type': 'application/json',
          ...(idempotencyKey ? { 'x-razorpay-idempotency-key': idempotencyKey } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      logger.warn({ err, path }, 'razorpay request failed');
      throw createError(502, 'Razorpay request failed', { cause: err });
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      logger.warn({ status: res.status, path, text }, 'razorpay returned an error');

      /*
       * Razorpay's own words, when it gave any.
       *
       * Its 4xx bodies carry `error.description` — "Amount exceeds maximum amount allowed.",
       * "The receipt field may not be greater than 40 characters." — and those are the only
       * thing that tells a buyer what to do next. Throwing a bare `Razorpay error (400)` logged
       * the reason and showed the customer nothing, which is how an amount over the account's
       * ceiling reached the screen as "Internal Server Error".
       *
       * 502 and not 500: the gateway refused, this service did not fail. A 4xx from Razorpay is
       * a refusal we are relaying, so it is exposed; anything else stays generic.
       */
      const description = (() => {
        try {
          const body = JSON.parse(text) as {
            error?: { description?: unknown; code?: unknown };
          };
          const said = body.error?.description;
          return typeof said === 'string' && said.trim() ? said.trim() : null;
        } catch {
          return null;
        }
      })();

      throw createError(
        502,
        description
          ? `Payment gateway refused this request: ${description}`
          : 'The payment gateway could not be reached',
        {
          code: 'PAYMENT_GATEWAY_REFUSED',
          // `expose` because the message is the gateway's own refusal, not our internals — the
          // error handler drops the message of anything it is not told to expose.
          expose: true,
          details: { gatewayStatus: res.status },
        },
      );
    }
    return (await res.json()) as T;
  };

  return {
    name: 'razorpay',

    isConfigured: () => Boolean(keyId && keySecret),

    createOrder: async (
      input: CreateOrderInput,
    ): Promise<{ providerOrderId: string }> => {
      // Fail fast on Razorpay's hard input limits, with a clear error instead of a
      // cryptic 502 from the API (a positive integer amount; receipt ≤ 40 chars).
      if (!Number.isInteger(input.amount) || input.amount <= 0) {
        throw createError(500, 'Razorpay order amount must be a positive integer', {
          code: 'RAZORPAY_BAD_AMOUNT',
        });
      }
      if (input.receipt.length > 40) {
        throw createError(500, 'Razorpay receipt exceeds 40 characters', {
          code: 'RAZORPAY_RECEIPT_TOO_LONG',
        });
      }
      const order = await call<{ id: string }>(
        'POST',
        '/orders',
        {
          amount: input.amount,
          currency: input.currency,
          receipt: input.receipt,
          notes: input.notes,
        },
        input.idempotencyKey,
      );
      return { providerOrderId: order.id };
    },

    verifyCallbackSignature: ({
      providerOrderId,
      providerPaymentId,
      signature,
    }): boolean => {
      if (!keySecret) return false;
      return safeEqualHex(
        signature,
        hmacHex(keySecret, `${providerOrderId}|${providerPaymentId}`),
      );
    },

    verifyWebhookSignature: (rawBody: string, signature: string): boolean => {
      if (!webhookSecret) return false;
      return safeEqualHex(signature, hmacHex(webhookSecret, rawBody));
    },

    parseWebhookEvent: (rawBody: string, eventId?: string): WebhookEvent => {
      let body: {
        event?: string;
        payload?: {
          payment?: { entity?: RzpPayment };
          refund?: { entity?: { id?: string; status?: string; amount?: number } };
          order?: { entity?: { id?: string; status?: string } };
        };
      };
      try {
        body = JSON.parse(rawBody);
      } catch (err) {
        throw createError(400, 'Invalid Razorpay webhook body', { cause: err });
      }
      const event = body.event ?? 'unknown';
      const payment = body.payload?.payment?.entity;
      const refund = body.payload?.refund?.entity;
      const order = body.payload?.order?.entity;
      const providerPaymentId = payment?.id ?? null;
      const providerOrderId = payment?.order_id ?? order?.id ?? null;
      const providerRefundId = refund?.id ?? null;
      const status = payment?.status ?? refund?.status ?? order?.status ?? null;
      // Prefer the provider's stable per-event id (X-Razorpay-Event-Id header, passed in);
      // it's identical across retries of the same event. Fall back to (event, entity,
      // status) when the header isn't available — also stable across a re-delivery.
      const entityId = providerPaymentId ?? providerRefundId ?? providerOrderId ?? '';
      const dedupeKey = eventId ?? `${event}:${entityId}:${status ?? ''}`;
      return {
        eventType: event,
        dedupeKey,
        providerOrderId,
        providerPaymentId,
        providerRefundId,
        status,
        method: payment?.method ?? null,
        amount: payment?.amount ?? refund?.amount ?? null,
        errorCode: payment?.error_code ?? null,
        errorDescription: payment?.error_description ?? null,
        raw: body,
      };
    },

    fetchPayment: async (providerPaymentId: string): Promise<ProviderPayment> => {
      const p = await call<RzpPayment>('GET', `/payments/${providerPaymentId}`);
      return toProviderPayment(p);
    },

    capture: async ({
      providerPaymentId,
      amount,
      currency,
    }): Promise<ProviderPayment> => {
      // Razorpay requires amount + currency on capture; valid only on an authorized
      // payment (the service gates on status before calling this).
      const p = await call<RzpPayment>('POST', `/payments/${providerPaymentId}/capture`, {
        amount,
        currency,
      });
      return toProviderPayment(p);
    },

    /* --- PAYMENTS PHASE 2 (refunds) — re-enable later ---
    refund: async ({
      providerPaymentId,
      amount,
      idempotencyKey,
    }): Promise<ProviderRefund> => {
      const r = await call<{ id: string; status?: string; amount?: number }>(
        'POST',
        `/payments/${providerPaymentId}/refund`,
        { amount },
        idempotencyKey,
      );
      return {
        providerRefundId: r.id,
        status: toRefundStatus(r.status ?? 'created'),
        amount: r.amount ?? amount,
      };
    },
    --- end PHASE 2 --- */
  };
};
