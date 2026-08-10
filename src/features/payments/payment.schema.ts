import {
  INSTALLMENT_STATUSES,
  ORDER_STATUSES,
  PAYMENT_PROVIDERS,
  PAYMENT_STATUSES,
  SERVICE_TYPES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Checkout request: one generic endpoint for every service. `segments` is the
 * per-service payload (each service's contributor validates its own `payload`);
 * `installments` is the user-chosen pay-in-parts split (omit for a single full payment).
 */
export const checkoutSchema = z
  .object({
    // Every order belongs to a project — required.
    projectId: z.string().uuid(),
    billingProfileId: z.string().uuid(),
    shippingAddressId: z.string().uuid().optional(),
    // Client-supplied idempotency key: a stable id the frontend reuses across retries of
    // the SAME checkout, so a double-submit returns the original order instead of creating
    // a duplicate. Omit to opt out (each call then creates a new order).
    idempotencyKey: z.string().trim().min(1).max(200).optional(),
    // The user's split (e.g. 30/70). Omit ⇒ one full-amount installment. Amounts are in
    // minor units and must sum to the order total (checked server-side). Bounded so a
    // client can't create an unbounded number of installment rows.
    installments: z
      .array(
        z.object({
          label: z.string().trim().max(80).optional(),
          amount: z.number().int().positive(),
        }),
      )
      .min(1)
      .max(12)
      .optional(),
    segments: z
      .array(
        z.object({
          serviceType: z.enum(SERVICE_TYPES),
          // Validated by that service's checkout contributor, not here.
          payload: z.unknown(),
        }),
      )
      .min(1),
  })
  .strict()
  .openapi('Checkout');

export type CheckoutInput = z.infer<typeof checkoutSchema>;

/** Checkout response: what the frontend needs to open the provider's checkout. */
export const checkoutResponseSchema = z
  .object({
    orderId: z.string().uuid(),
    paymentId: z.string().uuid(),
    provider: z.enum(PAYMENT_PROVIDERS),
    providerOrderId: z.string(),
    keyId: z.string(), // provider public key for the frontend SDK
    amount: z.number().int(), // this installment's amount (minor units)
    currency: z.string(),
  })
  .openapi('CheckoutResponse');

export type CheckoutResponse = z.infer<typeof checkoutResponseSchema>;

/**
 * Browser success-callback verification. Razorpay's Checkout returns these three fields
 * to the frontend on success; we verify the signature server-side (never trust the
 * browser) before optimistically reflecting the payment. The webhook remains authoritative.
 */
export const verifyPaymentSchema = z
  .object({
    providerOrderId: z.string().min(1),
    providerPaymentId: z.string().min(1),
    signature: z.string().min(1),
  })
  .openapi('VerifyPayment');

export type VerifyPaymentInput = z.infer<typeof verifyPaymentSchema>;

/** A payment's current state — used by the verify response and the status poll. */
export const paymentStatusSchema = z
  .object({
    id: z.string().uuid(),
    orderId: z.string().uuid(),
    installmentId: z.string().uuid(),
    provider: z.enum(PAYMENT_PROVIDERS),
    status: z.enum(PAYMENT_STATUSES),
    amount: z.number().int(),
    currency: z.string(),
    providerOrderId: z.string().nullable(),
    providerPaymentId: z.string().nullable(),
    method: z.string().nullable(),
  })
  .openapi('PaymentStatus');

export type PaymentStatusDto = z.infer<typeof paymentStatusSchema>;

/**
 * A project's payment picture in one call (for the "proceed to checkout" gate and a
 * per-project payments view): whether the project has a live order, how much of it is
 * paid, and the installment/payment breakdown. `order` is null when the project has no
 * live order (never checked out, or its only order was cancelled/expired).
 */
export const projectPaymentSummarySchema = z
  .object({
    projectId: z.string().uuid(),
    hasOrder: z.boolean(),
    order: z
      .object({
        id: z.string().uuid(),
        orderNumber: z.string(),
        status: z.enum(ORDER_STATUSES),
        currency: z.string(),
        totalAmount: z.number().int(), // minor units
        amountPaid: z.number().int(),
        amountDue: z.number().int(), // max(total - paid, 0)
        isFullyPaid: z.boolean(),
        expiresAt: z.string().nullable(),
        createdAt: z.string(),
      })
      .nullable(),
    installments: z.array(
      z.object({
        id: z.string().uuid(),
        sequence: z.number().int(),
        label: z.string().nullable(),
        amount: z.number().int(),
        status: z.enum(INSTALLMENT_STATUSES),
        dueDate: z.string().nullable(),
      }),
    ),
    payments: z.array(
      z.object({
        id: z.string().uuid(),
        installmentId: z.string().uuid(),
        status: z.enum(PAYMENT_STATUSES),
        amount: z.number().int(),
        method: z.string().nullable(),
        createdAt: z.string(),
      }),
    ),
  })
  .openapi('ProjectPaymentSummary');

export type ProjectPaymentSummaryDto = z.infer<typeof projectPaymentSummarySchema>;
