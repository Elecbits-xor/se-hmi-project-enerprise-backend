/**
 * Nothing live here today. `financialYear` moved to `shared/helpers/document-series.ts` so the four
 * series that stamp a year onto a number share one definition; what is left is the Phase 2 invoice
 * mapper below, parked with its imports so re-enabling it is uncommenting rather than rewriting.
 */

/* --- PAYMENTS PHASE 2 (order line -> invoice line mapper) — re-enable later ---
import type { OrderItemDraft } from './checkout.types.js';
import type { InvoiceItemDraft } from './payment.invoice.repository.js';

// The billing fields shared by an order line (draft OR persisted row) and an invoice line,
// so either can be copied onto an invoice.
type InvoiceLineSource = Pick<
  OrderItemDraft,
  | 'name'
  | 'description'
  | 'taxCode'
  | 'quantity'
  | 'uom'
  | 'unitAmount'
  | 'grossAmount'
  | 'discountAmount'
  | 'taxableAmount'
  | 'taxRateBps'
  | 'taxAmount'
  | 'taxComponents'
  | 'lineTotal'
>;

// Copy an order line onto an invoice line (frozen at issue time).
export const toInvoiceItemDraft = (i: InvoiceLineSource): InvoiceItemDraft => ({
  name: i.name,
  description: i.description,
  taxCode: i.taxCode,
  quantity: i.quantity,
  // `invoice_items.unit` is still loose text, so the order line's snapshot is printed by its
  // symbol. Repointing the invoice column at the catalogue is its own change.
  unit: i.uom?.symbol ?? null,
  unitAmount: i.unitAmount,
  grossAmount: i.grossAmount,
  discountAmount: i.discountAmount,
  taxableAmount: i.taxableAmount,
  taxRateBps: i.taxRateBps,
  taxAmount: i.taxAmount,
  taxComponents: i.taxComponents,
  lineTotal: i.lineTotal,
});
--- end PHASE 2 --- */
