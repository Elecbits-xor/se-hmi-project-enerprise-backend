/**
 * The tax-document plane (see docs/12): invoices (PI + tax invoice), invoice_items,
 * receipts, credit_notes. RECEIPTS are LIVE — one per captured payment (each settled
 * installment). The invoice / invoice_items / credit_note tables remain PAYMENTS PHASE 2
 * and stay commented out below; re-enable them with their enums when tax invoicing lands.
 *
 * INTERNATIONAL by design: no CGST/SGST/IGST columns. Tax is a generic total
 * (`tax_amount`) plus a `tax_components` breakdown in jsonb — India files it as
 * CGST+SGST or IGST, the EU as VAT, the US as sales-tax jurisdictions, with no schema
 * change. Tax identity is the generic `tax_id` + `tax_id_type` (GSTIN / VAT / EIN / …).
 */

import { bigint, char, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { receiptType } from './enums.js';
import { organizations } from './identity.js';
import { orderInstallments, orders } from './orders.js';
import { payments } from './payments.js';

/**
 * A tax component, stored in jsonb. `code` is the scheme's label ("CGST", "VAT",
 * "State Sales Tax"), `rateBps` the rate in basis points (1800 = 18%), `amount` the
 * money in minor units, `jurisdiction` optional (e.g. a US state). Still live because the
 * order tables (orders.tax_summary, order_items.tax_components) are typed with it.
 */
export type TaxComponent = {
  code: string;
  rateBps: number;
  amount: number;
  jurisdiction?: string;
};

/**
 * receipts — one per captured payment; acknowledges money received. Its content lives on
 * the payment; this row exists mainly for a stable, auditable number. The insert is
 * idempotent on the unique `payment_id`, so a re-delivered capture webhook can't mint two.
 */
export const receipts = pgTable(
  'receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    paymentId: uuid('payment_id')
      .notNull()
      .unique()
      .references(() => payments.id, { onDelete: 'cascade' }), // 1:1 with a captured payment
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    installmentId: uuid('installment_id')
      .notNull()
      .references(() => orderInstallments.id, { onDelete: 'cascade' }),
    receiptNumber: text('receipt_number').notNull().unique(),
    type: receiptType('type').notNull().default('payment_receipt'),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(), // copied from the payment — never defaulted here
    method: text('method'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(), // timestamp on the receipt recording when the money was received/captured
    documentKey: text('document_key'),
    documentGeneratedAt: timestamp('document_generated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_receipts_order').on(t.orderId)],
);

export type ReceiptRow = typeof receipts.$inferSelect;

/* --- PAYMENTS PHASE 2 (invoices / invoice_items / credit_notes) — re-enable later ---
// Re-enable the enums (invoiceType, invoiceStatus) and these extra imports alongside:
//   import { date, integer, jsonb } from 'drizzle-orm/pg-core';
//   import { DEFAULT_PAYMENT_CURRENCY } from '../../shared/constants/constants.js';
//   import { invoiceStatus, invoiceType } from './enums.js';

export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    // No payment_id on purpose: an invoice belongs to the ORDER, not one payment — the
    // order may be paid in parts / retried / captured more than once.
    invoiceNumber: text('invoice_number').notNull().unique(), // from number_sequences
    type: invoiceType('type').notNull(), // proforma (PI) | tax_invoice
    status: invoiceStatus('status').notNull().default('issued'),
    invoiceDate: date('invoice_date').notNull(),
    dueDate: date('due_date'),
    currency: char('currency', { length: 3 }).notNull().default(DEFAULT_PAYMENT_CURRENCY),
    // Where the supply is taxed (India: place of supply; generic elsewhere). Optional.
    placeOfSupply: text('place_of_supply'),
    // Both parties' tax registration, denormalized from the snapshots for queryability.
    sellerTaxId: text('seller_tax_id'),
    sellerTaxIdType: text('seller_tax_id_type'),
    buyerTaxId: text('buyer_tax_id'),
    buyerTaxIdType: text('buyer_tax_id_type'),
    // Immutable snapshots — everything needed to reproduce the document as issued.
    billingSnapshot: jsonb('billing_snapshot').notNull(),
    shippingSnapshot: jsonb('shipping_snapshot'),
    subtotalAmount: bigint('subtotal_amount', { mode: 'number' }).notNull(), // taxable base
    discountAmount: bigint('discount_amount', { mode: 'number' }).notNull().default(0),
    taxAmount: bigint('tax_amount', { mode: 'number' }).notNull().default(0), // Sum all components
    taxSummary: jsonb('tax_summary').$type<TaxComponent[]>(), // per-component totals (footer)
    roundingAmount: bigint('rounding_amount', { mode: 'number' }).notNull().default(0),
    totalAmount: bigint('total_amount', { mode: 'number' }).notNull(),
    documentKey: text('document_key'), // S3 key of the rendered PDF (lazy)
    documentGeneratedAt: timestamp('document_generated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_invoices_order').on(t.orderId)],
);

// invoice_items — frozen lines, copied from order_items at issue time so the invoice is
// self-contained. Tax is a generic total + component breakdown (no CGST/SGST/IGST).
export const invoiceItems = pgTable(
  'invoice_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    name: text('name').notNull(), // the line title (product/service name)
    description: text('description'), // extra detail under the name
    taxCode: text('tax_code'), // HSN / SAC / other jurisdiction code
    quantity: integer('quantity').notNull(),
    unit: text('unit'), // unit of measure — pcs, kg, hours…
    unitAmount: bigint('unit_amount', { mode: 'number' }).notNull(),
    grossAmount: bigint('gross_amount', { mode: 'number' }).notNull(), // qty × unit, pre-discount
    discountAmount: bigint('discount_amount', { mode: 'number' }).notNull().default(0),
    taxableAmount: bigint('taxable_amount', { mode: 'number' }).notNull(), // gross − discount
    taxRateBps: integer('tax_rate_bps').notNull().default(0), // effective total rate
    taxAmount: bigint('tax_amount', { mode: 'number' }).notNull().default(0),
    taxComponents: jsonb('tax_components').$type<TaxComponent[]>(), // this line's breakdown
    lineTotal: bigint('line_total', { mode: 'number' }).notNull(), // taxable + tax
  },
  (t) => [index('idx_invoice_items_invoice').on(t.invoiceId)],
);

// credit_notes — the refund tax document (tax reversal). Same generic tax model.
export const creditNotes = pgTable(
  'credit_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    refundId: uuid('refund_id'), // soft ref to refunds.id (avoids a cycle)
    creditNoteNumber: text('credit_note_number').notNull().unique(),
    creditNoteDate: date('credit_note_date').notNull(), // the document date (may differ from created_at)
    reason: text('reason'),
    currency: char('currency', { length: 3 }).notNull().default(DEFAULT_PAYMENT_CURRENCY),
    subtotalAmount: bigint('subtotal_amount', { mode: 'number' }).notNull(),
    taxAmount: bigint('tax_amount', { mode: 'number' }).notNull().default(0),
    taxSummary: jsonb('tax_summary').$type<TaxComponent[]>(),
    totalAmount: bigint('total_amount', { mode: 'number' }).notNull(),
    documentKey: text('document_key'),
    documentGeneratedAt: timestamp('document_generated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_credit_notes_invoice').on(t.invoiceId)],
);

export type InvoiceRow = typeof invoices.$inferSelect;
export type InvoiceItemRow = typeof invoiceItems.$inferSelect;
export type CreditNoteRow = typeof creditNotes.$inferSelect;
--- end PHASE 2 --- */
