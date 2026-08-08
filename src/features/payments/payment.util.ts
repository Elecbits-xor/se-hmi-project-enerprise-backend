/** India financial year for a date, e.g. Aug 2026 -> "2026-27" (FY starts in April). */
export const financialYear = (d: Date): string => {
  const y = d.getUTCFullYear();
  const start = d.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
};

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
  | 'unit'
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
  unit: i.unit,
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
