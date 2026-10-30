import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  DEFAULT_ORDER_RELEASE_RULE,
  DEFAULT_PAYMENT_CURRENCY,
} from '../../shared/constants/constants.js';
import {
  installmentKind,
  installmentStatus,
  lineType,
  orderClosedReason,
  orderFulfilmentStatus,
  orderPaymentStatus,
  orderReleaseRule,
  orderStatus,
  serviceType,
} from './enums.js';
import { memberships, organizations } from './identity.js';
// Type-only (erased at compile time) — no runtime dependency on invoices.ts.
import type { TaxComponent } from './invoices.js';
import type { QuotePackagingSnapshot } from './packaging.js';
import { projects } from './projects.js';
import type { QuoteUomSnapshot } from './uom.js';

/**
 * The commercial plane (see docs/12 §4.3–4.5): an ORDER is the single payable and the
 * target of the PI + tax invoice; its ORDER_ITEMS are generic billing lines (one service
 * emits as many as it needs); its ORDER_INSTALLMENTS are the payable portions (full
 * payment = one 100% row, step-by-step = N rows). Money is integer paise (bigint to
 * avoid overflow on large orders).
 */

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // Link back to the project SUPERTYPE, so an order can attach to any project kind —
    // component sourcing, assembly, box build — without a schema change.
    //
    // NOT NULL: checkout has required a project since the PO/PI gate landed, and the partial
    // unique index below is meaningless without it — a NULL project makes every row distinct,
    // which is why that index has never once fired.
    //
    // RESTRICT, not SET NULL: an order is a financial record, so it outranks the project it
    // bills for. Deleting a project that has orders is refused rather than silently orphaning
    // them (docs/23 §13).
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),

    // The vendor whose lines this order covers — the org behind `seller_tax_id`, which the
    // order already freezes at PI time. One order per (project, vendor): a component-sourcing
    // project bought from seven vendors has seven orders, seven totals, seven checkouts.
    //
    // Named `seller_`, not `vendor_`, to sit beside `seller_tax_id` / `seller_tax_id_type`
    // below — three adjacent columns describing one party should not use two words for it.
    sellerOrgId: uuid('seller_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    orderNumber: text('order_number').notNull().unique(), // from number_sequences (kind=order)

    /**
     * The buyer's purchase order number, frozen here from the `po_pi_agreements` row this order
     * was checked out against — PO/2026-27/0001.
     *
     * A copy, and deliberately so: the two are joinable through `(project_id, seller_org_id)`,
     * but every document downstream of an order quotes the PO, and a receipt or an invoice that
     * reads it live would show today's value against yesterday's delivery. It is also what makes
     * a three-way match possible without every reader reaching back to the agreement.
     *
     * Nullable only in principle: migration 0098 backfilled every existing order from its
     * agreement, and checkout has stamped it since. A null now means an order whose agreement
     * somehow has no number — worth noticing rather than papering over.
     */
    poNumber: text('po_number'),
    // THREE axes, because an order answers three separate questions and only the first can end
    // it (docs/28 §3.3). `status` is the lifecycle, and the `order_status` type now holds those
    // five values ONLY — the money values it used to carry were removed by rebuilding the type,
    // so "fully paid" is no longer expressible here. It is a state of the money, below.
    //
    // `status` is THIS ORDER's lifecycle — the agreement with one vendor — and NOT the project's
    // status: project progress lives elsewhere (box build `phase`, the per-vendor RFQ recipient
    // status). It answers "is this order still running?":
    //   draft     — checkout has not completed; nothing is payable. Checkout creates orders
    //               directly as `open`, so this default is rarely seen.
    //   open      — live: payable, and goods may be allocated and shipped.
    //   closed    — paid AND fully received, or short-closed (`closed_reason` says which).
    //   cancelled — ended before it completed. No endpoint sets this yet.
    //   expired   — nothing was ever paid before `expires_at`; the reconciliation worker ends it
    //               and the customer checks out again.
    status: orderStatus('status').notNull().default('draft'),
    // Money and goods, each recomputed from its own source: `payment_status` from `amount_paid`
    // against the installment schedule, `fulfilment_status` from the order's shipments after
    // every transition. They move independently — "fully paid, half shipped" is routine, and is
    // exactly what the old single enum could not say.
    //
    // `payment_status` (unpaid · partially_paid · paid) moves ONLY when money is actually
    // CAPTURED. It never reflects a payment ATTEMPT: an attempt the customer abandons midway,
    // cancels, or that fails is recorded on its own `payments` row (`payments.status` —
    // created / pending / authorized / captured / failed / cancelled, one row per attempt), and
    // the order simply stays `unpaid` or `partially_paid`. If nothing is ever captured, it is
    // `status` that ends the order (`expired`), not this column.
    paymentStatus: orderPaymentStatus('payment_status').notNull().default('unpaid'),
    fulfilmentStatus: orderFulfilmentStatus('fulfilment_status')
      .notNull()
      .default('unfulfilled'),

    // Whether goods may leave before the money covering them has arrived (docs/28 D3). Frozen
    // here at checkout rather than read from the vendor live, so a later change to the vendor's
    // terms cannot retroactively block a dispatch on an order already agreed.
    releaseRule: orderReleaseRule('release_rule')
      .notNull()
      .default(DEFAULT_ORDER_RELEASE_RULE),

    // Why the order ended. NULL while it is still running; set in the same transaction as
    // `status = 'closed'`, and the only thing that explains a closed order whose shipped
    // quantity is less than what was ordered (`short_closed`, docs/28 §13.0 J).
    closedReason: orderClosedReason('closed_reason'),

    // A live order parked without ending it — a payment dispute, a spec change mid-flight. Held
    // is not a lifecycle value: the order is still `open`, it simply refuses new dispatches, so
    // nothing about the §5.7 allocation or the installment schedule has to unwind.
    heldAt: timestamp('held_at', { withTimezone: true }),
    holdReason: text('hold_reason'),

    currency: char('currency', { length: 3 }).notNull().default(DEFAULT_PAYMENT_CURRENCY),
    subtotalAmount: bigint('subtotal_amount', { mode: 'number' }).notNull(), // Σ taxable lines
    discountAmount: bigint('discount_amount', { mode: 'number' }).notNull().default(0),
    taxAmount: bigint('tax_amount', { mode: 'number' }).notNull(), // Σ all tax components
    taxSummary: jsonb('tax_summary').$type<TaxComponent[]>(), // per-component totals (footer)
    roundingAmount: bigint('rounding_amount', { mode: 'number' }).notNull().default(0),
    totalAmount: bigint('total_amount', { mode: 'number' }).notNull(),
    amountPaid: bigint('amount_paid', { mode: 'number' }).notNull().default(0), // Σ settled installments
    // Where the supply is taxed (India: place of supply; generic elsewhere).
    placeOfSupply: text('place_of_supply'),
    // Both parties' tax registration, generic across countries (GSTIN / VAT / EIN / …).
    sellerTaxId: text('seller_tax_id'),
    sellerTaxIdType: text('seller_tax_id_type'),
    buyerTaxId: text('buyer_tax_id'), // frozen from the billing profile
    buyerTaxIdType: text('buyer_tax_id_type'),
    billingSnapshot: jsonb('billing_snapshot'), // frozen billing profile + address
    shippingSnapshot: jsonb('shipping_snapshot'),
    notes: jsonb('notes'),
    expiresAt: timestamp('expires_at', { withTimezone: true }), // unpaid orders expire -> re-checkout
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_orders_org').on(t.orgId),
    index('idx_orders_project').on(t.projectId),
    // At most one LIVE order per (project, VENDOR) — that vendor's lines can't be ordered
    // again while an order for them isn't cancelled/expired. The checkout service 409s first;
    // this is the structural backstop that also closes the concurrent-checkout race.
    //
    // Keyed on the seller because a component-sourcing project is bought from several vendors
    // at once; keyed on the project alone it would permit only the first of them. Fabrication
    // and assembly are unaffected — one accepted vendor means one seller, so the pair permits
    // exactly the single live order the project-only key was meant to.
    uniqueIndex('uq_active_order_per_project_seller')
      .on(t.projectId, t.sellerOrgId)
      .where(sql`${t.status} not in ('cancelled', 'expired')`),
    // Redundant as a key — `id` is unique on its own — and that is the point: `shipments`
    // copies the buyer and the seller for its two inboxes, and points a COMPOSITE FK at this
    // triple so neither copy can name an org this order does not have. Mirrors
    // `uq_documents_id_org` and `uq_projects_id_org`.
    unique('uq_orders_id_org_seller').on(t.id, t.orgId, t.sellerOrgId),
  ],
);

/**
 * order_installments — the payable portions of an order. A payment settles exactly one
 * installment; Σ amount across an order == orders.total_amount. `settled_payment_id` is
 * a soft reference to payments (no FK, to avoid a circular dependency — the payment
 * carries the real FK to the installment).
 */
export const orderInstallments = pgTable(
  'order_installments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    sequence: integer('sequence').notNull(), // 1-based order within the schedule
    label: text('label'), // e.g. "Advance 30%", "Component sourcing"
    kind: installmentKind('kind').notNull(), // financial split vs service-phase milestone
    amount: bigint('amount', { mode: 'number' }).notNull(),
    status: installmentStatus('status').notNull().default('pending'),
    dueDate: date('due_date'),
    settledPaymentId: uuid('settled_payment_id'), // soft ref to payments.id
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('uq_order_installments_seq').on(t.orderId, t.sequence)],
);

/**
 * order_items — a GENERIC billing line (not a parts list). Holds only the commercial/tax
 * facts every line needs; anything service-specific is delegated to `ref_id` (the
 * service's own detail table) and `metadata`. A discount is a negative-amount line.
 */
export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    // The milestone this line is paid under; null = whole-order (financial split).
    installmentId: uuid('installment_id').references(() => orderInstallments.id, {
      onDelete: 'set null',
    }),
    lineType: lineType('line_type').notNull(),
    serviceType: serviceType('service_type'), // set only on service lines
    refType: text('ref_type'), // the service detail table ref_id points at (CS: bom_quote_offer)
    refId: uuid('ref_id'), // the service's own detail/spec row
    name: text('name').notNull(), // the line title (product/service name)
    description: text('description'), // extra detail under the name
    taxCode: text('tax_code'), // HSN / SAC / other jurisdiction code
    quantity: integer('quantity').notNull(), // lump-sum job = 1
    // Quantity short-closed: agreed to never ship, rather than still owed. It sits in the §5.7
    // ceiling beside the allocations (Σ allocated + cancelled ≤ quantity), which is what lets an
    // order close while Σ shipped < Σ ordered without the arithmetic looking wrong.
    cancelledQuantity: integer('cancelled_quantity').notNull().default(0),
    // No `shippable` flag here on purpose (docs/28 D16). Every line an order carries today is
    // goods — one per service, N for component sourcing — so a goods/money boolean would be a
    // column that is always true. It arrives with the first line that is billed but never
    // dispatched (freight, tooling, a testing fee), not before.
    /**
     * What this line is COUNTED in, frozen from `global_uoms` at checkout.
     *
     * It replaces a free-text `unit`, which every one of the four checkout contributors filled
     * with the literal 'NoS' — including component sourcing, whose offer carries a real unit
     * snapshot that was read, ignored and retyped. A BOM is not all pieces: it carries wire,
     * sleeving and solder, measured in metres or grams, and a goods-in gate counting those in
     * "NoS" is counting the wrong thing.
     *
     * A snapshot rather than a `uom_id`, for the reason `QuoteUomSnapshot` gives: an order is a
     * commercial document, and one already sent has to keep reading as it was billed even after
     * the catalogue row is renamed or retired.
     *
     * Nullable because the column it replaces was, and because a line that predates the
     * catalogue has no honest answer. Checkout never writes null — a missing default unit fails
     * the order rather than billing a line nobody can count (see uom.defaults.ts).
     */
    uom: jsonb('uom').$type<QuoteUomSnapshot>(),

    /**
     * The form the goods are SUPPLIED in, frozen from `global_packagings` at checkout.
     *
     * Component sourcing is the only service that knows one at order time — the offer was
     * priced against a specific orderable variation, and its MOQ and price belong to that
     * variation. The other three quote a job, not a packaged part, so this is null for them and
     * the dispatcher states the form when the consignment is actually packed.
     *
     * Which is what it is FOR: `shipment_items.packaging` prefills from here, so the common case
     * (ships in what it was ordered in) is a confirmation rather than a re-entry, and a genuine
     * difference — reel ordered, cut tape shipped — is a visible change to a stated value
     * instead of a blank somebody filled in.
     */
    packaging: jsonb('packaging').$type<QuotePackagingSnapshot>(),

    unitAmount: bigint('unit_amount', { mode: 'number' }).notNull(), // frozen
    grossAmount: bigint('gross_amount', { mode: 'number' }).notNull(), // qty × unit, pre-discount
    discountAmount: bigint('discount_amount', { mode: 'number' }).notNull().default(0),
    taxableAmount: bigint('taxable_amount', { mode: 'number' }).notNull(), // gross − discount
    taxRateBps: integer('tax_rate_bps').notNull().default(0), // effective total rate (1800 = 18%)
    taxAmount: bigint('tax_amount', { mode: 'number' }).notNull().default(0),
    taxComponents: jsonb('tax_components').$type<TaxComponent[]>(), // this line's breakdown
    lineTotal: bigint('line_total', { mode: 'number' }).notNull(), // taxable + tax
    metadata: jsonb('metadata'), // frozen per-service snapshot (CS: source, basis, supplier)
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_order_items_order').on(t.orderId),
    // What `shipment_items` points its composite FK at, so an allocation cannot name a line
    // belonging to a different order than the shipment it sits on.
    unique('uq_order_items_id_order').on(t.id, t.orderId),
  ],
);

export type OrderRow = typeof orders.$inferSelect;
export type OrderInstallmentRow = typeof orderInstallments.$inferSelect;
export type OrderItemRow = typeof orderItems.$inferSelect;
