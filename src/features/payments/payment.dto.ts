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
 * A project's payment summary: the live order (or null), its paid/due split, and the
 * installment + payment breakdown. `data` is null when the project has no live order.
 */
export const toProjectPaymentSummary = (
  projectId: string,
  data: {
    order: OrderRow;
    installments: OrderInstallmentRow[];
    payments: PaymentRow[];
  } | null,
  receipts: ReceiptDetailRow[],
): ProjectPaymentSummaryDto => {
  const receiptItems = receipts.map(toReceiptListItem);
  if (!data) {
    return {
      projectId,
      hasOrder: false,
      order: null,
      installments: [],
      payments: [],
      receipts: receiptItems,
    };
  }
  const { order, installments, payments } = data;
  return {
    projectId,
    hasOrder: true,
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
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
    receipts: receiptItems,
  };
};

/** A receipt with its order + installment context — the detail view. `amount` is this
 *  payment; the order block's paid/due are read live from the order row. */
export const toReceipt = ({
  receipt,
  order,
  installment,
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
}: ReceiptDetailRow): ReceiptListItemDto => ({
  id: receipt.id,
  receiptNumber: receipt.receiptNumber,
  amount: receipt.amount,
  currency: receipt.currency,
  method: receipt.method,
  receivedAt: receipt.receivedAt.toISOString(),
  orderId: order.id,
  orderNumber: order.orderNumber,
  installment: {
    id: installment.id,
    sequence: installment.sequence,
    label: installment.label,
  },
});
