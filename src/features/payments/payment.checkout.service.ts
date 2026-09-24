import { randomUUID } from 'node:crypto';
import createError from 'http-errors';
import { env } from '../../config/env.js';
import type { PaymentRow } from '../../db/schema/index.js';
import {
  DEFAULT_PAYMENT_CURRENCY,
  MIN_CHARGE_AMOUNT_MINOR,
} from '../../shared/constants/constants.js';
import type { ServiceType } from '../../shared/constants/constants.js';
import type { PoPiRepository } from '../po-pi/po-pi.repository.js';
import { poPiCheckoutBlockedReason } from '../po-pi/po-pi.util.js';
import type { ProjectsRepository } from '../projects/projects.repository.js';
import type { CheckoutContributor, OrderItemDraft } from './checkout.types.js';
import {
  type InstallmentDraft,
  type OrderRepository,
} from './payment.order.repository.js';
import type { PaymentRepository } from './payment.repository.js';
import type {
  CheckoutInput,
  CheckoutResponse,
  PayInstallmentInput,
} from './payment.schema.js';
import { financialYear } from '../../shared/helpers/document-series.js';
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
  poPi: Pick<PoPiRepository, 'findActiveByProjectVendor'>;
  projects: ProjectsRepository;
  orderRepo: OrderRepository;
  paymentRepo: PaymentRepository;
}) => {
  const { provider, getContributor, poPi, projects, orderRepo, paymentRepo } = deps;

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

    // Reject a duplicate checkout for THIS VENDOR with a clean 409 that carries the existing
    // order's actual status (awaiting_payment / partially_paid / paid / …) so the client can act
    // on it. Scoped to the seller so it mirrors `uq_active_order_per_project_seller` exactly —
    // it refuses what the database would refuse, and permits a second vendor on the same project,
    // which is the whole point of sourcing per line (docs/23 §17).
    const activeOrder = await orderRepo.findActiveByProjectSeller(
      ctx.orgId,
      input.projectId,
      input.vendorOrgId,
    );
    if (activeOrder) {
      // Names the VENDOR, because the guard is per (project, seller): another vendor on the same
      // project can still check out. The code stays `PROJECT_ALREADY_ORDERED` — clients may branch
      // on it, and renaming it buys nothing the message does not already say.
      throw createError(
        409,
        `This vendor already has an order on this project (${activeOrder.status})`,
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
        vendorOrgId: input.vendorOrgId,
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
    // TODO: need to confirm the installments with the vendor customer can't put installments of their choice.
    const installmentDrafts = resolveInstallments(input.installments, total);
    if (installmentDrafts.some((i) => i.amount < MIN_CHARGE_AMOUNT_MINOR)) {
      throw createError(
        400,
        `Each payment must be at least ${MIN_CHARGE_AMOUNT_MINOR} minor units`,
        { code: 'CHECKOUT_AMOUNT_TOO_SMALL' },
      );
    }

    // 4. PO→PI gate + party/tax identity, enforced ONCE here (not per contributor). The handshake
    //    must be COMPLETE (`pi_accepted`) before we can charge — the mutual commitment. Checkout
    //    carries no billing/shipping ids: the buyer snapshot (frozen at PO-issue) and seller tax id
    //    (frozen at PI-issue) are inherited from the agreement and re-frozen onto the order. The
    //    error names the pending step (PO awaiting acceptance, PI not issued, …).
    const agreement = await poPi.findActiveByProjectVendor(
      input.projectId,
      input.vendorOrgId,
    );
    if (!agreement || agreement.status !== 'pi_accepted') {
      throw createError(409, poPiCheckoutBlockedReason(agreement?.status ?? null), {
        code: 'CHECKOUT_PI_NOT_ACCEPTED',
      });
    }

    const now = new Date();

    // 5. Atomic write (order + installments + items + order number) — owned by the repo.
    const { order, firstInstallment } = await orderRepo.createOrder({
      series: financialYear(now),
      installments: installmentDrafts,
      items,
      order: {
        orgId: ctx.orgId,
        projectId: input.projectId,
        // The seller is the vendor on the agreement the gate above just required — the org
        // behind the `sellerTaxId` copied a few lines down. Always present: no agreement, no
        // checkout.
        sellerOrgId: agreement.vendorOrgId,
        // The PO this order is being placed under, copied from the agreement the gate just
        // required. Frozen like the tax identities beside it: every document downstream — the
        // receipt at the buyer's gate, an invoice, a three-way match — quotes the PO, and
        // reading it live would show today's value against a delivery made months ago.
        poNumber: agreement.poNumber,
        // Lifecycle and money are separate axes now (docs/28 §3.1). An order is born LIVE and
        // unpaid: `open` says the agreement is running, `payment_status` carries the money. The
        // single `awaiting_payment` this replaces conflated the two, which is why an order that
        // was fully paid but half shipped had nothing to say.
        status: 'open',
        paymentStatus: 'unpaid',
        currency: DEFAULT_PAYMENT_CURRENCY,
        subtotalAmount: subtotal,
        discountAmount: discount,
        taxAmount: tax,
        totalAmount: total,
        amountPaid: 0,
        placeOfSupply: agreement.placeOfSupply,
        sellerTaxId: agreement.sellerTaxId,
        sellerTaxIdType: agreement.sellerTaxIdType,
        buyerTaxId: agreement.buyerTaxId,
        buyerTaxIdType: agreement.buyerTaxIdType,
        billingSnapshot: agreement.billingSnapshot,
        shippingSnapshot: agreement.shippingSnapshot,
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

  /**
   * Open a provider order for a specific pending installment of an EXISTING order — how
   * installments 2..N of a split get paid (checkout only opens the first). No line data or
   * PO/PI re-check: the order was already gated and frozen at checkout; this just charges one
   * of its installments. Returns the same shape as checkout so the frontend opens it identically.
   */
  const payInstallment = async (
    ctx: { orgId: string },
    installmentId: string,
    input: PayInstallmentInput,
  ): Promise<CheckoutResponse> => {
    const installment = await orderRepo.findInstallment(installmentId);
    if (!installment) throw createError(404, 'Installment not found');

    // Tenant scope: the installment's order must belong to the caller's org. Using findById
    // (org-scoped) means a wrong-org installment id 404s exactly like a missing one.
    const order = await orderRepo.findById(ctx.orgId, installment.orderId);
    if (!order) throw createError(404, 'Installment not found');

    // The order must still be payable, which is now two questions (docs/28 §3.1): is the
    // agreement live (`open` — not draft, cancelled, expired or closed), and is money still
    // owed. `partially_paid` is payable; `paid` is not.
    if (order.status !== 'open' || order.paymentStatus === 'paid') {
      throw createError(
        409,
        `This order is not payable (${order.status}, ${order.paymentStatus})`,
        { code: 'ORDER_NOT_PAYABLE' },
      );
    }
    // …and the installment itself must not be settled or cancelled.
    if (installment.status === 'paid' || installment.status === 'cancelled') {
      throw createError(409, `This installment is ${installment.status}`, {
        code: 'INSTALLMENT_NOT_PAYABLE',
      });
    }

    // Milestone splits pay IN SEQUENCE: the target must be the earliest still-outstanding
    // installment (cancelled ones are skipped, not blocking). This stops installment 3 being
    // paid before 2. listInstallments is ordered by sequence, so the first non-terminal row is
    // the next payable; since the target is outstanding here, one always exists.
    const installments = await orderRepo.listInstallments(order.id);
    const nextPayable = installments.find(
      (i) => i.status !== 'paid' && i.status !== 'cancelled',
    );
    if (nextPayable && nextPayable.id !== installmentId) {
      throw createError(409, 'Pay the earlier installment first', {
        code: 'INSTALLMENT_OUT_OF_ORDER',
      });
    }

    // Idempotent replay for a client-supplied key (a double-submit of the SAME pay action).
    const idempotencyKey = input.idempotencyKey
      ? `installment:${ctx.orgId}:${input.idempotencyKey}`
      : undefined;
    if (idempotencyKey) {
      const existing = await paymentRepo.findByIdempotencyKey(idempotencyKey);
      if (existing && existing.orgId === ctx.orgId) return toCheckoutResponse(existing);
    }

    // Double-payment guard: if a payment for this installment is already in flight, replay it
    // instead of opening a second provider order (mirrors uq_active_payment_per_installment).
    const active = await paymentRepo.findActiveForInstallment(installmentId);
    if (active) return toCheckoutResponse(active);

    // A fresh, unique key per genuine attempt, so a retry AFTER a failed one (its payment is
    // terminal, no longer "active") isn't blocked by the unique idempotency_key.
    const paymentKey = idempotencyKey ?? `installment:${installmentId}:${randomUUID()}`;
    const { providerOrderId } = await provider.createOrder({
      amount: installment.amount,
      currency: order.currency,
      receipt: order.orderNumber.slice(0, 40),
      notes: { orderId: order.id, installmentId },
      idempotencyKey: paymentKey,
    });
    const payment = await paymentRepo.insertPayment({
      orgId: ctx.orgId,
      orderId: order.id,
      installmentId,
      provider: provider.name,
      amount: installment.amount,
      currency: order.currency,
      status: 'created',
      providerOrderId,
      idempotencyKey: paymentKey,
    });

    return toCheckoutResponse(payment);
  };

  return { createCheckout, payInstallment };
};

export type CheckoutService = ReturnType<typeof createCheckoutService>;
