import createError from 'http-errors';
import { env } from '../../config/env.js';
import type { PaymentRow } from '../../db/schema/index.js';
import {
  DEFAULT_PAYMENT_CURRENCY,
  MIN_CHARGE_AMOUNT_MINOR,
  SELLER_GSTIN,
} from '../../shared/constants/constants.js';
import type { ServiceType } from '../../shared/constants/constants.js';
import type { BillingRepository } from '../billing/billing.repository.js';
import type { ProjectsRepository } from '../projects/projects.repository.js';
import type { CheckoutContributor, OrderItemDraft } from './checkout.types.js';
import {
  type InstallmentDraft,
  type OrderRepository,
} from './payment.order.repository.js';
import type { PaymentRepository } from './payment.repository.js';
import type { CheckoutInput, CheckoutResponse } from './payment.schema.js';
import { financialYear } from './payment.util.js';
import type { PaymentProvider } from './providers/index.js';

/**
 * Checkout orchestration (see docs/12 §5): build the frozen billing lines from every
 * service segment, compute the totals, resolve the installment split, then hand a fully
 * computed draft to the order repository, which performs the atomic write (order +
 * installments + items, and the number allocation) in ONE transaction. Finally create the
 * provider order for the first installment and our payment row. Deliberately minimal: tax
 * is 0 for now.
 *
 * All dependencies are injected (repos, the provider, the contributor resolver) — the
 * controller is the composition root that binds them to the request-scoped db.
 *
 * PHASE 1 (this build): order + installments + items + provider order + payment. Enough to
 * prove a component-sourcing payment works end to end. The proforma invoice is written but
 * commented out (tagged PHASE 2, inside the order repo's tx) — switch it on later.
 */

const ORDER_EXPIRY_MS = 3 * 24 * 60 * 60 * 1000; // unpaid orders expire in 3 days

const sum = (items: OrderItemDraft[], pick: (i: OrderItemDraft) => number): number =>
  items.reduce((acc, i) => acc + pick(i), 0);

/** Build installment drafts from the user's split (or a single full-amount one). */
const resolveInstallments = (
  input: CheckoutInput['installments'],
  total: number,
): InstallmentDraft[] => {
  // Full Payment
  if (!input || input.length === 0) {
    return [
      {
        sequence: 1,
        kind: 'financial',
        amount: total,
        status: 'pending',
        label: 'Full payment',
      },
    ];
  }
  const parts = input.reduce((a, p) => a + p.amount, 0);
  if (parts !== total) {
    throw createError(400, `Installments (${parts}) must sum to the total (${total})`, {
      code: 'CHECKOUT_INSTALLMENTS_MISMATCH',
    });
  }
  return input.map((p, idx) => ({
    sequence: idx + 1,
    kind: 'financial',
    amount: p.amount,
    status: 'pending',
    label: p.label ?? `Payment Part ${idx + 1} of ${input.length}`,
  }));
};

/** Build the checkout response from a payment row (fresh checkout or idempotent replay). */
const toCheckoutResponse = (payment: PaymentRow): CheckoutResponse => ({
  orderId: payment.orderId,
  paymentId: payment.id,
  provider: payment.provider,
  providerOrderId: payment.providerOrderId ?? '',
  keyId: env.razorpay.keyId ?? '',
  amount: payment.amount,
  currency: payment.currency,
});

export const createCheckoutService = (deps: {
  provider: PaymentProvider;
  getContributor: (type: ServiceType) => CheckoutContributor;
  billing: BillingRepository;
  projects: ProjectsRepository;
  orderRepo: OrderRepository;
  paymentRepo: PaymentRepository;
}) => {
  const { provider, getContributor, billing, projects, orderRepo, paymentRepo } = deps;

  const createCheckout = async (
    ctx: { orgId: string; membershipId: string },
    input: CheckoutInput,
  ): Promise<CheckoutResponse> => {
    // The provider is guaranteed configured here — the route's requirePaymentsConfigured
    // guard 503s at the boundary, so services don't re-check.

    // 0. Idempotency: if this key already produced a checkout, replay that order rather than
    //    creating a duplicate (guards a double-submit). Namespaced by org.
    const idempotencyKey = input.idempotencyKey
      ? `checkout:${ctx.orgId}:${input.idempotencyKey}`
      : undefined;
    if (idempotencyKey) {
      const existing = await paymentRepo.findByIdempotencyKey(idempotencyKey);
      if (existing && existing.orgId === ctx.orgId) return toCheckoutResponse(existing);
    }

    // The order must attach to a project the caller's org owns (the FK alone only checks
    // the project exists, not that it's this org's).
    if (!(await projects.findById(ctx.orgId, input.projectId))) {
      throw createError(404, 'Project not found');
    }

    // A project can have only one LIVE order — reject a duplicate checkout with a clean
    // 409 that carries the existing order's actual status (awaiting_payment / partially_paid
    // / paid / …) so the client can act on it. The DB's uq_active_order_per_project index is
    // the backstop against the race.
    const activeOrder = await orderRepo.findActiveByProject(ctx.orgId, input.projectId);
    if (activeOrder) {
      throw createError(
        409,
        `This project already has an order (${activeOrder.status})`,
        {
          code: 'PROJECT_ALREADY_ORDERED',
        },
      );
    }

    // 1. Build billing lines from every segment via its service's contributor.
    const items: OrderItemDraft[] = [];
    for (const seg of input.segments) {
      const contributor = getContributor(seg.serviceType);
      const built = await contributor.buildItems({
        orgId: ctx.orgId,
        projectId: input.projectId,
        payload: seg.payload,
      });
      items.push(...built);
    }
    if (items.length === 0) {
      throw createError(400, 'Checkout has no billable items', {
        code: 'CHECKOUT_EMPTY',
      });
    }

    // 2. Totals (minor units). Tax is 0 for now — added in a later pass.
    const subtotal = sum(items, (i) => i.taxableAmount);
    const discount = sum(items, (i) => i.discountAmount ?? 0);
    const tax = sum(items, (i) => i.taxAmount ?? 0);
    const total = subtotal + tax;
    // Guard a non-finite / non-integer total (e.g. a bad line amount) — `NaN <= 0` is false,
    // so it would otherwise slip through and fail deep at the bigint insert.
    if (!Number.isSafeInteger(total) || total <= 0) {
      throw createError(400, 'Checkout total must be a positive integer', {
        code: 'CHECKOUT_BAD_TOTAL',
      });
    }

    // 3. Installments — user-chosen split or a single full payment. Every installment is
    //    eventually charged, so each must clear the provider's minimum (else it 502s later).
    const installmentDrafts = resolveInstallments(input.installments, total);
    if (installmentDrafts.some((i) => i.amount < MIN_CHARGE_AMOUNT_MINOR)) {
      throw createError(
        400,
        `Each payment must be at least ${MIN_CHARGE_AMOUNT_MINOR} minor units`,
        { code: 'CHECKOUT_AMOUNT_TOO_SMALL' },
      );
    }

    // 4. Billing identity (+ optional shipping), snapshotted onto the order.
    const profile = await billing.findBillingProfile(ctx.orgId, input.billingProfileId);
    if (!profile) throw createError(404, 'Billing profile not found');
    const shipping = input.shippingAddressId
      ? await billing.findShippingAddress(ctx.orgId, input.shippingAddressId)
      : undefined;
    if (input.shippingAddressId && !shipping) {
      throw createError(404, 'Shipping address not found');
    }
    const billingSnapshot = { ...profile };
    const shippingSnapshot = shipping ? { ...shipping } : null;

    const now = new Date();

    // 5. Atomic write (order + installments + items + order number) — owned by the repo.
    const { order, firstInstallment } = await orderRepo.createOrder({
      series: financialYear(now),
      installments: installmentDrafts,
      items,
      order: {
        orgId: ctx.orgId,
        projectId: input.projectId ?? null,
        status: 'awaiting_payment',
        currency: DEFAULT_PAYMENT_CURRENCY,
        subtotalAmount: subtotal,
        discountAmount: discount,
        taxAmount: tax,
        totalAmount: total,
        amountPaid: 0,
        placeOfSupply: profile.stateCode ?? null,
        sellerTaxId: SELLER_GSTIN,
        sellerTaxIdType: 'gstin',
        buyerTaxId: profile.taxId,
        buyerTaxIdType: profile.taxIdType,
        billingSnapshot,
        shippingSnapshot,
        expiresAt: new Date(now.getTime() + ORDER_EXPIRY_MS),
        createdByMembershipId: ctx.membershipId,
      },
    });

    // 6. Provider order for the first installment + our payment row (external call, so
    //    outside any transaction). Reuse the client idempotency key when given (so a retry
    //    hits the same provider order + payment), else derive one from the fresh order.
    const paymentIdempotencyKey =
      idempotencyKey ?? `checkout:${order.id}:${firstInstallment.id}`;
    const { providerOrderId } = await provider.createOrder({
      amount: firstInstallment.amount,
      currency: order.currency,
      receipt: order.orderNumber.slice(0, 40),
      notes: { orderId: order.id, installmentId: firstInstallment.id },
      idempotencyKey: paymentIdempotencyKey,
    });
    const payment = await paymentRepo.insertPayment({
      orgId: ctx.orgId,
      orderId: order.id,
      installmentId: firstInstallment.id,
      provider: provider.name,
      amount: firstInstallment.amount,
      currency: order.currency,
      status: 'created',
      providerOrderId,
      idempotencyKey: paymentIdempotencyKey,
    });

    return toCheckoutResponse(payment);
  };

  return { createCheckout };
};

export type CheckoutService = ReturnType<typeof createCheckoutService>;
