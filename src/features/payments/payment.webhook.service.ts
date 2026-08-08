import createError from 'http-errors';
import { logger } from '../../config/logger.js';
import type { SettlementRepository } from './payment.settlement.repository.js';
import type { PaymentProvider } from './providers/index.js';

/**
 * Webhook processing (docs/12 §5.2, Phase 4) — the provider is the source of truth, so
 * this is where payments actually settle. The service owns the provider-facing concerns:
 * verify the signature against the RAW body, parse the event, and (after the state
 * transaction commits) do the external work — capturing an authorized payment. The atomic
 * "record event + advance state" transaction lives in the injected settlement repository,
 * which returns a structured outcome this reacts to.
 *
 * PHASE 1 (this build): verify → settle (captured/authorized/failed). Enough to confirm a
 * component-sourcing payment settles. Fulfilment dispatch on full payment is PHASE 2 — see
 * the note in the `captured` branch.
 */
export const createWebhookService = (deps: {
  provider: PaymentProvider;
  settlement: SettlementRepository;
}) => {
  const { provider, settlement } = deps;

  const handleWebhook = async (input: {
    rawBody: string;
    signature: string;
    eventId?: string;
  }): Promise<void> => {
    // Reject anything we can't attribute to the provider — never trust an unsigned body.
    if (!provider.verifyWebhookSignature(input.rawBody, input.signature)) {
      throw createError(400, 'Invalid webhook signature', {
        code: 'WEBHOOK_BAD_SIGNATURE',
      });
    }
    const event = provider.parseWebhookEvent(input.rawBody, input.eventId);

    // Atomic record + advance (idempotent on dedupe_key) — owned by the repository.
    const outcome = await settlement.recordAndApply(event, provider.name);

    switch (outcome.kind) {
      case 'deduped':
        logger.debug({ dedupeKey: event.dedupeKey }, 'duplicate webhook ignored');
        break;
      case 'unknown':
        logger.warn(
          { dedupeKey: event.dedupeKey, eventType: event.eventType },
          'webhook for unknown payment',
        );
        break;
      case 'ignored':
        logger.info({ eventType: event.eventType }, 'webhook event ignored');
        break;
      case 'noop':
        break;
      case 'amount_mismatch':
        logger.error(
          { dedupeKey: event.dedupeKey, eventType: event.eventType },
          'webhook capture amount mismatch — not settled, needs investigation',
        );
        break;
      case 'failed':
        break;
      case 'captured':
        // --- PAYMENTS PHASE 2 (fulfilment dispatch) — re-enable later ---
        // When re-enabled: have `applyCaptured` return the settled `items`, inject a
        // fulfilment resolver, and here `if (outcome.fullyPaid)` dispatch
        // getFulfilmentHandler(type).fulfil(refId) per line (post-commit, idempotent).
        break;
      case 'authorized':
        // Not on auto-capture: capture now (external call, post-commit). The resulting
        // `payment.captured` webhook then settles the payment.
        if (outcome.capture) {
          logger.info(
            { providerPaymentId: outcome.capture.providerPaymentId },
            'capturing authorized payment',
          );
          await provider.capture(outcome.capture);
        }
        break;
    }
  };

  return { handleWebhook };
};

export type WebhookService = ReturnType<typeof createWebhookService>;
