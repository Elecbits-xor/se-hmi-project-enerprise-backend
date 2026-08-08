import type { Request, Response } from 'express';
import { createSettlementRepository } from './payment.settlement.repository.js';
import { createWebhookService } from './payment.webhook.service.js';
import { createPaymentProvider } from './providers/index.js';

/**
 * Public, provider-signed webhook endpoint. It is NOT authenticated — the provider proves
 * itself with an HMAC signature over the raw body, which the service verifies. The route
 * feeds this a RAW Buffer body (not JSON-parsed) so the HMAC is over the exact bytes sent.
 * Composition root: wires the webhook service with the settlement repo bound to req.db.
 */
const provider = createPaymentProvider();

const webhookService = (req: Request) =>
  createWebhookService({ provider, settlement: createSettlementRepository(req.db) });

export const paymentWebhookController = {
  razorpay: async (req: Request, res: Response): Promise<void> => {
    const signature = req.header('x-razorpay-signature') ?? '';
    const eventId = req.header('x-razorpay-event-id') ?? undefined;
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';

    await webhookService(req).handleWebhook({ rawBody, signature, eventId });

    // Ack so the provider stops retrying; an invalid signature throws 400 instead.
    res.status(200).json({ received: true });
  },
};
