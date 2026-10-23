import { and, desc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  orderInstallments,
  orders,
  organizations,
  receipts,
  type OrderInstallmentRow,
  type OrderRow,
  type ReceiptRow,
} from '../../db/schema/index.js';

/** A receipt joined to its order + settled installment and the order's two parties — the read
 *  shape every receipt endpoint assembles its response from. */
export type ReceiptDetailRow = {
  receipt: ReceiptRow;
  order: OrderRow;
  installment: OrderInstallmentRow;
  vendorOrg: { id: string; name: string };
  customerOrg: { id: string; name: string };
};

// `organizations` joined twice — once as the order's seller, once as its buyer — so each needs
// its own name in the query.
const sellerOrg = alias(organizations, 'seller_org');
const buyerOrg = alias(organizations, 'buyer_org');

// The columns every receipt read selects, so the four of them cannot drift apart.
const receiptDetailColumns = {
  receipt: receipts,
  order: orders,
  installment: orderInstallments,
  vendorOrg: { id: sellerOrg.id, name: sellerOrg.name },
  customerOrg: { id: buyerOrg.id, name: buyerOrg.name },
};

/**
 * Tax-document data access: receipts (LIVE) and — PAYMENTS PHASE 2, commented below —
 * invoices (PI + tax invoice), their frozen lines, and credit notes. The single owner of
 * these tables. Build this on the TRANSACTION handle in the settlement path so a document
 * and the payment it acknowledges commit (or roll back) together.
 *
 * `insertReceipt` is idempotent on the unique `payment_id`, so a capture re-processed by
 * both the webhook and the verify path can't mint two receipts.
 */
export const createInvoiceRepository = (db: DbClient) => ({
  /**
   * Insert a receipt, idempotent on the unique `payment_id`. Returns the new row, or
   * `undefined` when one already existed for the payment.
   */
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

  /** One receipt with its order + installment, scoped to the org (tenant isolation). */
  findReceiptDetail: async (
    orgId: string,
    id: string,
  ): Promise<ReceiptDetailRow | undefined> => {
    const rows = await db.orm
      .select(receiptDetailColumns)
      .from(receipts)
      .innerJoin(orders, eq(orders.id, receipts.orderId))
      .innerJoin(orderInstallments, eq(orderInstallments.id, receipts.installmentId))
      .innerJoin(sellerOrg, eq(sellerOrg.id, orders.sellerOrgId))
      .innerJoin(buyerOrg, eq(buyerOrg.id, orders.orgId))
      .where(and(eq(receipts.id, id), eq(receipts.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** All receipts raised on a project (across its orders), newest first, org-scoped. */
  listReceiptsByProject: async (
    orgId: string,
    projectId: string,
  ): Promise<ReceiptDetailRow[]> =>
    db.orm
      .select(receiptDetailColumns)
      .from(receipts)
      .innerJoin(orders, eq(orders.id, receipts.orderId))
      .innerJoin(orderInstallments, eq(orderInstallments.id, receipts.installmentId))
      .innerJoin(sellerOrg, eq(sellerOrg.id, orders.sellerOrgId))
      .innerJoin(buyerOrg, eq(buyerOrg.id, orders.orgId))
      .where(and(eq(receipts.orgId, orgId), eq(orders.projectId, projectId)))
      .orderBy(desc(receipts.receivedAt)),

  /** One receipt, seen by the vendor it pays: found through its order's seller, not the buyer
   *  the receipt is issued to — so a vendor reads only receipts for its own orders. */
  findReceiptDetailForSeller: async (
    sellerOrgId: string,
    id: string,
  ): Promise<ReceiptDetailRow | undefined> => {
    const rows = await db.orm
      .select(receiptDetailColumns)
      .from(receipts)
      .innerJoin(orders, eq(orders.id, receipts.orderId))
      .innerJoin(orderInstallments, eq(orderInstallments.id, receipts.installmentId))
      .innerJoin(sellerOrg, eq(sellerOrg.id, orders.sellerOrgId))
      .innerJoin(buyerOrg, eq(buyerOrg.id, orders.orgId))
      .where(and(eq(receipts.id, id), eq(orders.sellerOrgId, sellerOrgId)))
      .limit(1);
    return rows[0];
  },

  /** Every receipt on a project for orders this vendor sells, newest first. */
  listReceiptsByProjectForSeller: async (
    sellerOrgId: string,
    projectId: string,
  ): Promise<ReceiptDetailRow[]> =>
    db.orm
      .select(receiptDetailColumns)
      .from(receipts)
      .innerJoin(orders, eq(orders.id, receipts.orderId))
      .innerJoin(orderInstallments, eq(orderInstallments.id, receipts.installmentId))
      .innerJoin(sellerOrg, eq(sellerOrg.id, orders.sellerOrgId))
      .innerJoin(buyerOrg, eq(buyerOrg.id, orders.orgId))
      .where(and(eq(orders.sellerOrgId, sellerOrgId), eq(orders.projectId, projectId)))
      .orderBy(desc(receipts.receivedAt)),

  /* --- PAYMENTS PHASE 2 (invoices / invoice_items / credit notes) — re-enable with the
     tables in db/schema/invoices.ts. Adds these imports alongside:
       import { eq } from 'drizzle-orm';
       import {
         creditNotes, invoiceItems, invoices,
         type CreditNoteRow, type InvoiceItemRow, type InvoiceRow,
       } from '../../db/schema/index.js';

  // An invoice line to insert (invoice id + row id assigned by the repo).
  export type InvoiceItemDraft = Omit<typeof invoiceItems.$inferInsert, 'id' | 'invoiceId'>;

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

  insertCreditNote: async (
    values: typeof creditNotes.$inferInsert,
  ): Promise<CreditNoteRow> => {
    const [row] = await db.orm.insert(creditNotes).values(values).returning();
    return row;
  },
  --- end PHASE 2 --- */
});

export type InvoiceRepository = ReturnType<typeof createInvoiceRepository>;
