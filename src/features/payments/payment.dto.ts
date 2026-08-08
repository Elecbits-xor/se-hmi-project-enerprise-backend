import type { PaymentRow } from '../../db/schema/index.js';
import type { PaymentStatusDto } from './payment.schema.js';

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
