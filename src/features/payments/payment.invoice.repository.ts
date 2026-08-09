// --- PAYMENTS PHASE 2 (invoices / receipts / credit notes repository) — re-enable later ---
// The entire tax-document data-access layer is PHASE 2, so it is commented out to keep the
// PHASE 1 review surface small. The invoice/receipt/credit-note tables it uses are likewise
// commented in db/schema/invoices.ts — re-enable both together.

/* --- PAYMENTS PHASE 2 — re-enable later ---
import { eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  creditNotes,
  invoiceItems,
  invoices,
  receipts,
  type CreditNoteRow,
  type InvoiceItemRow,
  type InvoiceRow,
  type ReceiptRow,
} from '../../db/schema/index.js';

// Tax-document data access: invoices (PI + tax invoice), their frozen lines, receipts, and
// credit notes. The only place these are written. insertReceipt is idempotent on payment_id
// (unique), so a re-processed capture webhook can't mint a second receipt.

// An invoice line to insert (invoice id + row id assigned by the repo).
export type InvoiceItemDraft = Omit<typeof invoiceItems.$inferInsert, 'id' | 'invoiceId'>;

export const createInvoiceRepository = (db: DbClient) => ({
  insertInvoice: async (values: typeof invoices.$inferInsert): Promise<InvoiceRow> => {
    const [row] = await db.orm.insert(invoices).values(values).returning();
    return row;
  },

  insertInvoiceItems: async (
    invoiceId: string,
    drafts: InvoiceItemDraft[],
  ): Promise<InvoiceItemRow[]> => {
    if (drafts.length === 0) return [];
    return db.orm
      .insert(invoiceItems)
      .values(drafts.map((d) => ({ ...d, invoiceId })))
      .returning();
  },

  // Both invoices for an order (proforma + tax_invoice), if issued.
  findByOrder: async (orderId: string): Promise<InvoiceRow[]> =>
    db.orm.select().from(invoices).where(eq(invoices.orderId, orderId)),

  // Insert a receipt idempotently (unique payment_id); undefined if one already exists.
  insertReceipt: async (
    values: typeof receipts.$inferInsert,
  ): Promise<ReceiptRow | undefined> => {
    const [row] = await db.orm
      .insert(receipts)
      .values(values)
      .onConflictDoNothing({ target: receipts.paymentId })
      .returning();
    return row;
  },

  insertCreditNote: async (
    values: typeof creditNotes.$inferInsert,
  ): Promise<CreditNoteRow> => {
    const [row] = await db.orm.insert(creditNotes).values(values).returning();
    return row;
  },
});

export type InvoiceRepository = ReturnType<typeof createInvoiceRepository>;
--- end PHASE 2 --- */
