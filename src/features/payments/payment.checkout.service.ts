import { randomUUID } from 'node:crypto';
import createError from 'http-errors';
import { env } from '../../config/env.js';
import type { PaymentRow } from '../../db/schema/index.js';
import {
  MAX_INSTALLMENTS,
  MIN_CHARGE_AMOUNT_MINOR,
} from '../../shared/constants/constants.js';
import type { Currency, ServiceType } from '../../shared/constants/constants.js';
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
  CheckoutPreview,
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

  /**
   * The billable lines for a checkout, and what they come to — in MINOR units of the order's
   * own currency, which is the currency the provider will be charged in.
   *
   * Extracted so the preview and the charge cannot disagree. They used not to: the browser
   * composed an installment schedule from the QUOTED total while this derived its own from the
   * stored offers and converted it to rupees, so `$2,934.00` was charged as `₹2,78,201.88` and a
   * schedule adding up to the dollars was parts of a total that did not exist. That mismatch is
   * why the split used to be offered on rupee quotes alone.
   *
   * Both halves of it are gone now: an order is billed in the currency it was quoted in, so the
   * figures agree again, and the preview still exists because agreeing by construction beats
   * agreeing by arithmetic that two codebases have to keep in step.
   *
   * Running the SAME contributors over the SAME input is the only way to be sure, so this is a
   * function rather than a second implementation: a preview that recomputed the total would just
   * move the guess one layer down.
   *
   * Reads only. It creates no order, reserves nothing and has no side effects — the preview
   * depends on that.
   */
  const deriveTotals = async (
    orgId: string,
    input: Pick<CheckoutInput, 'projectId' | 'vendorOrgId' | 'segments'>,
  ): Promise<{
    items: OrderItemDraft[];
    currency: Currency;
    subtotal: number;
    discount: number;
    tax: number;
    total: number;
  }> => {
    const items: OrderItemDraft[] = [];
    // What the order will be denominated in, learned from the contributors rather than fixed:
    // each one reports the currency its lines are priced in, and an order records exactly one.
    const currencies = new Set<Currency>();
    for (const seg of input.segments) {
      const contributor = getContributor(seg.serviceType);
      const built = await contributor.buildItems({
        orgId,
        projectId: input.projectId,
        vendorOrgId: input.vendorOrgId,
        payload: seg.payload,
      });
      items.push(...built.items);
      /*
       * Only a contributor that actually billed something gets a say in the currency.
       *
       * Recorded unconditionally, a segment that produced no lines could outvote the basket it
       * sits beside: an empty USD contributor next to a real INR one reads as a mixed basket
       * and is refused, naming a currency that bills nothing.
       */
      if (built.items.length > 0) currencies.add(built.currency);
    }
    if (items.length === 0) {
      throw createError(400, 'Checkout has no billable items', {
        code: 'CHECKOUT_EMPTY',
      });
    }
    /*
     * A basket spanning two currencies is refused here, the way a single service already refuses
     * one internally (`CHECKOUT_CURRENCY_MIXED` in sourcing). The order header holds one currency
     * and one total; summing dollars into rupees to fill them would bill a number no quote states.
     *
     * Converting instead is deliberately NOT the fallback. Every stored rate runs to INR, so the
     * only mixture we could settle is one that happens to include rupees — a rule that would hold
     * until the day a second foreign currency arrived, and then fail on a live checkout.
     */
    if (currencies.size > 1) {
      throw createError(
        409,
        `This checkout mixes currencies (${[...currencies].sort().join(', ')}); one order is billed in one currency`,
        {
          code: 'CHECKOUT_CURRENCY_MIXED',
          details: { currencies: [...currencies].sort() },
        },
      );
    }

    const [currency] = [...currencies];
    /*
     * Billable lines, and nothing saying what they are priced in.
     *
     * Its own refusal rather than a fall-through to CHECKOUT_EMPTY above, which describes a
     * different fault — that basket has nothing in it; this one has lines nobody can put a
     * price on. Answering the second with the first sends a caller looking for a missing item
     * that is sitting right there.
     *
     * And emphatically not a default. Falling back to a settlement currency here would bill
     * real lines in a currency no quote states, which is the ninety-fivefold error the money
     * module refuses one layer down — a guess is only cheaper than a refusal until it is wrong.
     *
     * Unreachable while every contributor reports the currency of the lines it just built, so
     * this is the compiler's proof of that rather than a branch expected to fire: it is what
     * lets `currency` be a `Currency` below instead of a cast resting on a comment.
     */
    if (!currency) {
      throw createError(422, 'This checkout has no currency, so it cannot be billed', {
        code: 'CHECKOUT_CURRENCY_MISSING',
      });
    }

    // Minor units. Tax is 0 for now — added in a later pass.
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
    return { items, currency, subtotal, discount, tax, total };
  };

  /**
   * What checking out would cost, without checking out.
   *
   * The number a split is composed against. It deliberately does NOT run the PO/PI gate or the
   * duplicate-order guard: this answers "how much", and a buyer reading a schedule has not asked
   * to be told their handshake is incomplete — `createCheckout` refuses that on its own, with a
   * message naming the pending step. The one thing it does reject is a basket with nothing in
   * it, because there is no honest total for that.
   */
  const previewCheckout = async (
    ctx: { orgId: string },
    input: Pick<CheckoutInput, 'projectId' | 'vendorOrgId' | 'segments'>,
  ): Promise<CheckoutPreview> => {
    if (!(await projects.findById(ctx.orgId, input.projectId))) {
      throw createError(404, 'Project not found');
    }
    const { items, currency, subtotal, discount, tax, total } = await deriveTotals(
      ctx.orgId,
      input,
    );
    const minInstallmentAmount = MIN_CHARGE_AMOUNT_MINOR[currency];
    return {
      subtotal,
      discount,
      tax,
      total,
      /*
       * The currency the ORDER will carry — the basket's own, not a fixed settlement currency.
       * It is still returned rather than assumed by the client: the client knows what the quote
       * says, and this endpoint exists to state what will actually be CHARGED. The two agree
       * again now that nothing is converted, and the day a basket settles somewhere other than
       * where it was quoted, this is the field that says so.
       */
      currency,
      lineCount: items.length,
      /*
       * The smallest a single part may be, sent with the total so the client holds no constant
       * of its own to keep in step. Per-currency: 100 minor units is ₹1 and equally $1, and a
       * third currency has to state its own floor rather than inherit the rupee one.
       */
      minInstallmentAmount,
      /*
       * The most parts this basket can carry — the total over that floor, since a ₹3 order
       * cannot be three ₹1 parts and a fourth of nothing — and then capped by the schema's own
       * limit, which the division alone ignores.
       *
       * Both bounds, or the number is a half-truth: the division said 846 for an $846.84 order,
       * which is true of the provider's floor and false of the endpoint, and a preview must
       * never offer a split the checkout would answer with a 400.
       */
      maxInstallments: Math.max(
        1,
        Math.min(MAX_INSTALLMENTS, Math.floor(total / minInstallmentAmount)),
      ),
    };
  };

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

    // 1–2. The billable lines and what they come to. Shared with the preview below, so the
    //      figure a buyer splits against is the figure this charges — see `deriveTotals`.
    const { items, currency, subtotal, discount, tax, total } = await deriveTotals(
      ctx.orgId,
      input,
    );

    // 3. Installments — user-chosen split or a single full payment. Every installment is
    //    eventually charged, so each must clear the provider's minimum (else it 502s later).
    //    The floor is per-currency: 100 minor units is ₹1 but also $1, and the provider applies
    //    its own in each.
    // TODO: need to confirm the installments with the vendor customer can't put installments of their choice.
    const minInstallmentAmount = MIN_CHARGE_AMOUNT_MINOR[currency];
    const installmentDrafts = resolveInstallments(input.installments, total);
    if (installmentDrafts.some((i) => i.amount < minInstallmentAmount)) {
      throw createError(
        400,
        `Each payment must be at least ${minInstallmentAmount} minor units (${currency})`,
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
        // The basket's own currency, carried from the contributors. An order used to be placed
        // in rupees whatever it was quoted in; it is now billed in the currency the customer was
        // quoted, so the order, its installments and the provider order all agree with the PI.
        currency,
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

  return { createCheckout, previewCheckout, payInstallment };
};

export type CheckoutService = ReturnType<typeof createCheckoutService>;
