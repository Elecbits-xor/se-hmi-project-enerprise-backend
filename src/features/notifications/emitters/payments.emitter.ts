import type { PaymentService } from '../../payments/payment.service.js';
import type { SubmissionsService } from '../../submissions/submissions.service.js';
import type { EventMap } from '../notifications.types.js';

/**
 * Payment and feedback events. Only a payment confirmed `captured` announces itself: the verify
 * call can end at `authorized` when the provider fetch fails, and that money is not in yet.
 */

export const paymentEvents: EventMap<PaymentService> = {
  verifyCallback: ([orgId, , membershipId], payment) =>
    membershipId && payment.status === 'captured'
      ? {
          type: 'payment.verified',
          actor: { membershipId, orgId, portalType: 'customer' },
          payload: {
            paymentId: payment.id,
            orderId: payment.orderId,
            amount: payment.amount,
            currency: payment.currency,
          },
        }
      : null,
};

export const submissionEvents: EventMap<SubmissionsService> = {
  create: ([ctx], submission) => ({
    type: 'submission.created',
    actor: {
      membershipId: ctx.membershipId,
      orgId: ctx.orgId,
      portalType: ctx.portalType,
    },
    payload: { submissionId: submission.id },
  }),
};
