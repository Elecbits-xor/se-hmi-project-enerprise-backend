import createError from 'http-errors';
import { logger } from '../../config/logger.js';
import { toPaymentStatusDto } from './payment.dto.js';
import type { PaymentRepository } from './payment.repository.js';
import type { PaymentStatusDto, VerifyPaymentInput } from './payment.schema.js';
import type { SettlementRepository } from './payment.settlement.repository.js';
import type { PaymentProvider, ProviderPayment } from './providers/index.js';

/**
 * Read side of the money plane: the browser success-callback verification and the status
 * poll. Verify CONFIRMS the payment with the provider (fetchPayment) and reflects that
 * authoritative status through the same idempotent settlement path the webhook uses — so
 * verify doubles as a backup when a webhook is delayed or undelivered. If the provider is
 * unreachable it falls back to an optimistic `authorized` nudge. Dependencies are injected
 * (the controller binds the repos to the request-scoped db).
 */
export const createPaymentService = (deps: {
  provider: PaymentProvider;
  repo: PaymentRepository;
  settlement: SettlementRepository;
}) => {
  const { provider, repo, settlement } = deps;

  const verifyCallback = async (
    orgId: string,
    input: VerifyPaymentInput,
  ): Promise<PaymentStatusDto> => {
    const ok = provider.verifyCallbackSignature({
      providerOrderId: input.providerOrderId,
      providerPaymentId: input.providerPaymentId,
      signature: input.signature,
    });
    if (!ok) {
      throw createError(400, 'Invalid payment signature', {
        code: 'PAYMENT_BAD_SIGNATURE',
      });
    }

    const payment = await repo.findByProviderOrderId(input.providerOrderId);
    // Tenant isolation: a valid signature still only maps to the caller's own payment.
    if (!payment || payment.orgId !== orgId) {
      throw createError(404, 'Payment not found');
    }

    // Confirm the real status with the provider, then reflect it via the shared settlement
    // path (idempotent — a racing webhook can't be double-applied). If the provider call
    // fails, fall back to the optimistic nudge so the frontend still gets a status.
    let providerPayment: ProviderPayment | undefined;
    try {
      providerPayment = await provider.fetchPayment(input.providerPaymentId);
    } catch (err) {
      logger.warn(
        { err, paymentId: payment.id },
        'fetchPayment failed on verify; falling back to optimistic nudge',
      );
    }

    if (providerPayment) {
      const outcome = await settlement.reconcile(payment, providerPayment);
      if (outcome.kind === 'amount_mismatch') {
        logger.error(
          { paymentId: payment.id },
          'verify capture amount mismatch — not settled, needs investigation',
        );
      }
    } else {
      await repo.markAuthorizedIfPending(payment.id, input.providerPaymentId);
    }

    logger.info({ paymentId: payment.id }, 'payment callback verified');
    // Return the freshest state (settlement/nudge ran on its own row read).
    const current = await repo.findById(orgId, payment.id);
    return toPaymentStatusDto(current ?? payment);
  };

  const getPayment = async (orgId: string, id: string): Promise<PaymentStatusDto> => {
    const payment = await repo.findById(orgId, id);
    if (!payment) throw createError(404, 'Payment not found');
    return toPaymentStatusDto(payment);
  };

  return { verifyCallback, getPayment };
};

export type PaymentService = ReturnType<typeof createPaymentService>;
