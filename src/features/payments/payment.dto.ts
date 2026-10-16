import type { OrderInstallmentRow, OrderRow, PaymentRow } from '../../db/schema/index.js';
import type { ReceiptDetailRow } from './payment.invoice.repository.js';
import type {
  PaymentStatusDto,
  ProjectPaymentSummaryDto,
  ReceiptDto,
  ReceiptListItemDto,
} from './payment.schema.js';

/**
 * Pure row -> response mappers for the money plane. Because each return type is the
 * `z.infer<>` DTO, a schema change fails to compile here until the mapper is updated —
 * the API response can't silently drift from what's documented.
 */

/** A payment row as the frontend polls it (verify + status endpoints). */
export const toPaymentStatusDto = (p: PaymentRow): PaymentStatusDto => ({
  id: p.id,
  orderId: p.orderId,
  installmentId: p.installmentId,
  provider: p.provider,
  status: p.status,
  amount: p.amount,
  currency: p.currency,
  providerOrderId: p.providerOrderId,
  providerPaymentId: p.providerPaymentId,
  method: p.method,
});

/**
 * A project's payment summary, grouped by vendor: each live order with its paid/due split and its
 * own installment + payment breakdown.
 *
 * A list rather than one order, because a project can be bought from several vendors at once and
 * each is a separate commercial document with its own total and schedule (docs/23 §17). An empty
 * array means nothing has been checked out — the flag that used to say so is `orders.length > 0`.
 */
export const toProjectPaymentSummary = (
  projectId: string,
  orders: {
    order: OrderRow;
    vendorOrg: { id: string; name: string };
    customerOrg: { id: string; name: string };
    installments: OrderInstallmentRow[];
    payments: PaymentRow[];
  }[],
  receipts: ReceiptDetailRow[],
): ProjectPaymentSummaryDto => ({
  projectId,
  orders: orders.map(({ order, vendorOrg, customerOrg, installments, payments }) => ({
    vendorOrg,
    customerOrg,
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      paymentStatus: order.paymentStatus,
      fulfilmentStatus: order.fulfilmentStatus,
      currency: order.currency,
      totalAmount: order.totalAmount,
      amountPaid: order.amountPaid,
      amountDue: Math.max(order.totalAmount - order.amountPaid, 0),
      isFullyPaid: order.amountPaid >= order.totalAmount,
      expiresAt: order.expiresAt?.toISOString() ?? null,
      createdAt: order.createdAt.toISOString(),
    },
    installments: installments.map((i) => ({
      id: i.id,
      sequence: i.sequence,
      label: i.label,
      amount: i.amount,
      status: i.status,
      dueDate: i.dueDate,
    })),
    payments: payments.map((p) => ({
      id: p.id,
      installmentId: p.installmentId,
      status: p.status,
      amount: p.amount,
      method: p.method,
      createdAt: p.createdAt.toISOString(),
    })),
  })),
  receipts: receipts.map(toReceiptListItem),
});

/** A receipt with its order + installment context — the detail view. `amount` is this
 *  payment; the order block's paid/due are read live from the order row. */
export const toReceipt = ({
  receipt,
  order,
  installment,
  vendorOrg,
  customerOrg,
}: ReceiptDetailRow): ReceiptDto => ({
  id: receipt.id,
  receiptNumber: receipt.receiptNumber,
  type: receipt.type,
  amount: receipt.amount,
  currency: receipt.currency,
  method: receipt.method,
  receivedAt: receipt.receivedAt.toISOString(),
  createdAt: receipt.createdAt.toISOString(),
  order: {
    id: order.id,
    orderNumber: order.orderNumber,
    vendorOrg,
    customerOrg,
    currency: order.currency,
    totalAmount: order.totalAmount,
    amountPaid: order.amountPaid,
    amountDue: Math.max(order.totalAmount - order.amountPaid, 0),
    isFullyPaid: order.amountPaid >= order.totalAmount,
  },
  installment: {
    id: installment.id,
    sequence: installment.sequence,
    label: installment.label,
    amount: installment.amount,
    status: installment.status,
  },
});

/** A receipt as a project-list row (its order ref + a brief installment). */
export const toReceiptListItem = ({
  receipt,
  order,
  installment,
  vendorOrg,
  customerOrg,
}: ReceiptDetailRow): ReceiptListItemDto => ({
  id: receipt.id,
  receiptNumber: receipt.receiptNumber,
  amount: receipt.amount,
  currency: receipt.currency,
  method: receipt.method,
  receivedAt: receipt.receivedAt.toISOString(),
  orderId: order.id,
  orderNumber: order.orderNumber,
  vendorOrg,
  customerOrg,
  installment: {
    id: installment.id,
    sequence: installment.sequence,
    label: installment.label,
  },
});
