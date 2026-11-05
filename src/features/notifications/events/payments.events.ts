import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * Payment events — a customer's payment confirmed captured on return from the payment page. The
 * verify call returns no vendor, so the processor loads the order's seller.
 */

export const paymentEvents = [
  defineEvent(
    'payment.verified',
    z.object({
      paymentId: z.string().uuid(),
      orderId: z.string().uuid(),
      amount: z.number(),
      currency: z.string(),
    }),
  ),
] as const;
