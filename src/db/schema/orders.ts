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
import { DEFAULT_PAYMENT_CURRENCY } from '../../shared/constants/constants.js';
import {
  installmentKind,
  installmentStatus,
  lineType,
  orderStatus,
  serviceType,
} from './enums.js';
import { memberships, organizations } from './identity.js';
// Type-only (erased at compile time) — no runtime dependency on invoices.ts.
import type { TaxComponent } from './invoices.js';
import { projects } from './projects.js';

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
    status: orderStatus('status').notNull().default('draft'),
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
    unit: text('unit'), // unit of measure — pcs, kg, hours…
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
  (t) => [index('idx_order_items_order').on(t.orderId)],
);

export type OrderRow = typeof orders.$inferSelect;
export type OrderInstallmentRow = typeof orderInstallments.$inferSelect;
export type OrderItemRow = typeof orderItems.$inferSelect;
