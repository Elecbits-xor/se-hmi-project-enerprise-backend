import {
  INSTALLMENT_STATUSES,
  ORDER_FULFILMENT_STATUSES,
  ORDER_PAYMENT_STATUSES,
  ORDER_STATUSES,
  PAYMENT_PROVIDERS,
  PAYMENT_STATUSES,
  RECEIPT_TYPES,
  MAX_INSTALLMENTS,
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
    // WHICH vendor's basket is being paid for. Required: a project can carry a live order per
    // vendor, so "check out this project" is ambiguous once it is sourced from several
    // (docs/23 §17). For fabrication and assembly this is the single accepted vendor.
    vendorOrgId: z.string().uuid(),
    // No billing/shipping ids: the buyer + seller identity is inherited from the project's
    // pi_accepted PO/PI agreement (frozen at PO/PI issue). A project without one can't check out.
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
      .max(MAX_INSTALLMENTS)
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
 * Body of the checkout PREVIEW: the same basket as a checkout, minus everything that commits.
 *
 * `installments` and `idempotencyKey` are deliberately absent — there is nothing to split yet
 * and nothing to make idempotent, because the preview writes nothing.
 */
export const checkoutPreviewSchema = checkoutSchema
  .pick({ projectId: true, vendorOrgId: true, segments: true })
  .strict()
  .openapi('CheckoutPreview');

export type CheckoutPreviewInput = z.infer<typeof checkoutPreviewSchema>;

/**
 * What checking out would cost, so a buyer can compose a split against the figure that will
 * actually be charged rather than the one their quote happens to show.
 *
 * Minor units, in `currency` — which is the ORDER's currency, not the quote's. A quote priced in
 * dollars is converted before it reaches here, so `$2,934.00` arrives as `₹2,78,201.88`; a client
 * splitting the dollars was dividing a total that does not exist, which is why the split used to
 * be offered on rupee quotes alone.
 *
 * `minInstallmentAmount` and `maxInstallments` ride along so the client keeps no copy of the
 * provider's floor or of this endpoint's own limit. Both are facts about THIS basket: the most
 * parts possible is the total over the floor, capped by MAX_INSTALLMENTS, so a small order
 * honestly reports that it cannot be divided and a large one is never offered a split the
 * checkout would refuse.
 */
export const checkoutPreviewResponseSchema = z
  .object({
    subtotal: z.number().int(),
    discount: z.number().int(),
    tax: z.number().int(),
    total: z.number().int(),
    currency: z.string(),
    lineCount: z.number().int(),
    minInstallmentAmount: z.number().int(),
    maxInstallments: z.number().int(),
  })
  .openapi('CheckoutPreviewResponse');

export type CheckoutPreview = z.infer<typeof checkoutPreviewResponseSchema>;

/**
 * Pay a specific pending installment of an EXISTING order (installments 2..N of a split, the
 * first is opened by checkout). Carries no line data — the installment already exists — only
 * an optional idempotency key so a double-submit of the same pay action replays the same
 * provider order instead of opening a second.
 */
export const payInstallmentSchema = z
  .object({
    idempotencyKey: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .openapi('PayInstallment');

export type PayInstallmentInput = z.infer<typeof payInstallmentSchema>;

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
 * A party to an order. BOTH sides come down on every payment read — the vendor it is paid to and
 * the customer who pays — so the customer's view and the vendor's view are one shape, the way the
 * PO/PI agreement already carries both orgs. Which one to show is the reader's choice.
 */
const orgRefSchema = z.object({ id: z.string().uuid(), name: z.string() });

/** One receipt as a list row — the receipts raised on a project (each carries its order ref
 *  since a project may have more than one order over its life). Embedded in the project
 *  payment summary so the payments page needs a single call. */
export const receiptListItemSchema = z
  .object({
    id: z.string().uuid(),
    receiptNumber: z.string(),
    amount: z.number().int(),
    currency: z.string(),
    method: z.string().nullable(),
    receivedAt: z.string().datetime(),
    orderId: z.string().uuid(),
    orderNumber: z.string(),
    // Who the receipt's order is between — on a project bought from several vendors, which one.
    vendorOrg: orgRefSchema,
    customerOrg: orgRefSchema,
    installment: z.object({
      id: z.string().uuid(),
      sequence: z.number().int(),
      label: z.string().nullable(),
    }),
  })
  .openapi('ReceiptListItem');

export type ReceiptListItemDto = z.infer<typeof receiptListItemSchema>;

/**
 * A project's payment picture in one call (for the "proceed to checkout" gate and a
 * per-project payments view): whether the project has a live order, how much of it is
 * paid, the installment/payment breakdown, and every receipt raised on the project.
 * `order` is null when the project has no live order (never checked out, or its only order
 * was cancelled/expired) — receipts can still be present from a past paid order.
 */
/** One vendor's live order on a project, with its own installments and payments. A project
 *  sourced from several vendors has one of these each — they are separate commercial documents
 *  with separate totals and separate payment schedules (docs/23 §17). */
const vendorOrderSummarySchema = z.object({
  vendorOrg: orgRefSchema,
  customerOrg: orgRefSchema,
  order: z.object({
    id: z.string().uuid(),
    orderNumber: z.string(),
    // Three axes (docs/28 §3.1): the agreement, the money, the goods. `status` carries only the
    // five lifecycle values — the money values it used to hold were removed from the type itself.
    status: z.enum(ORDER_STATUSES),
    paymentStatus: z.enum(ORDER_PAYMENT_STATUSES),
    fulfilmentStatus: z.enum(ORDER_FULFILMENT_STATUSES),
    currency: z.string(),
    totalAmount: z.number().int(), // minor units
    amountPaid: z.number().int(),
    amountDue: z.number().int(), // max(total - paid, 0)
    isFullyPaid: z.boolean(),
    expiresAt: z.string().nullable(),
    createdAt: z.string(),
  }),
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
});

/**
 * A project's payment state, grouped by vendor.
 *
 * `orders` was a single order + a `hasOrder` flag, which returned an arbitrary one of N once a
 * project could be bought from several vendors. Each vendor's order is its own commercial
 * document, so they are listed rather than collapsed; "has this project got an order" is now
 * `orders.length > 0`.
 *
 * `receipts` stays project-wide: they span the whole history, including orders from vendors with
 * nothing live now.
 */
export const projectPaymentSummarySchema = z
  .object({
    projectId: z.string().uuid(),
    orders: z.array(vendorOrderSummarySchema),
    receipts: z.array(receiptListItemSchema), // every receipt raised on the project, newest first
  })
  .openapi('ProjectPaymentSummary');

export type ProjectPaymentSummaryDto = z.infer<typeof projectPaymentSummarySchema>;

/**
 * A payment receipt — acknowledges ONE captured payment (one settled installment).
 * `amount` is what THIS payment settled; the `order` block carries the running
 * total/paid/due (read live from the order) and `installment` the milestone it paid, both
 * derived by join so the receipt row itself stays a minimal immutable record.
 */
export const receiptSchema = z
  .object({
    id: z.string().uuid(),
    receiptNumber: z.string(),
    type: z.enum(RECEIPT_TYPES),
    amount: z.number().int(), // this payment (minor units)
    currency: z.string(),
    method: z.string().nullable(),
    receivedAt: z.string().datetime(),
    createdAt: z.string().datetime(),
    order: z.object({
      id: z.string().uuid(),
      orderNumber: z.string(),
      // Who paid whom — a receipt read or printed on its own has to say.
      vendorOrg: orgRefSchema,
      customerOrg: orgRefSchema,
      currency: z.string(),
      totalAmount: z.number().int(),
      amountPaid: z.number().int(),
      amountDue: z.number().int(), // max(total - paid, 0)
      isFullyPaid: z.boolean(),
    }),
    installment: z.object({
      id: z.string().uuid(),
      sequence: z.number().int(),
      label: z.string().nullable(),
      amount: z.number().int(),
      status: z.enum(INSTALLMENT_STATUSES),
    }),
  })
  .openapi('Receipt');

export type ReceiptDto = z.infer<typeof receiptSchema>;
