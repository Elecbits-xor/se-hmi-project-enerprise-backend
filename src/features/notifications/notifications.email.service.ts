import type { EmailMessage } from '../../shared/email.js';
import type { NotificationsRepository } from './notifications.repository.js';
import type { EmailJob } from './notifications.processor.service.js';

/**
 * The email Lambda's core — send one queued notification email and record the outcome. Pure
 * orchestration over an injected repository and sender, so it can be exercised with stubs.
 *
 * The outcome tells the handler what to say to SQS: `retry` is the only one that hands the job
 * back for redelivery; every other outcome is final and the message is acknowledged.
 */

export type DeliveryOutcome = 'sent' | 'skipped' | 'failed' | 'retry';

// Outlives the Lambda's timeout, so a row is never claimed twice while one invocation is still
// sending — and short enough that a crashed invocation's row is free again by the redelivery.
const LEASE_SECONDS = 60;
// Includes the attempt that claims the row; beyond this a retryable error is final.
const MAX_ATTEMPTS = 5;

// SES errors a retry cannot fix: the message or the sending account itself is refused.
// Throttling and service errors are absent on purpose — those clear up and are retried.
const PERMANENT_SES_ERRORS = new Set([
  'MessageRejected',
  'MailFromDomainNotVerifiedException',
  'AccountSuspendedException',
  'SendingPausedException',
]);

const errorName = (err: unknown): string =>
  err instanceof Error ? err.name : 'UnknownError';
const errorMessage = (err: unknown): string =>
  err instanceof Error ? `${err.name}: ${err.message}` : String(err);

export interface EmailDeps {
  repo: Pick<
    NotificationsRepository,
    'claimDelivery' | 'markSent' | 'markFailed' | 'releaseDelivery'
  >;
  send: (msg: EmailMessage) => Promise<string | undefined>;
}

export const deliverEmail = async (
  job: EmailJob,
  deps: EmailDeps,
): Promise<DeliveryOutcome> => {
  // Already sent, or another invocation holds it: SQS handed us a duplicate.
  const claim = await deps.repo.claimDelivery(job.deliveryId, LEASE_SECONDS);
  if (!claim) return 'skipped';

  try {
    const messageId = await deps.send({
      to: job.to,
      subject: job.subject,
      html: job.html,
      text: job.text,
    });
    await deps.repo.markSent(job.deliveryId, messageId ?? null);
    return 'sent';
  } catch (err) {
    if (PERMANENT_SES_ERRORS.has(errorName(err)) || claim.attempts >= MAX_ATTEMPTS) {
      await deps.repo.markFailed(job.deliveryId, errorMessage(err));
      return 'failed';
    }
    await deps.repo.releaseDelivery(job.deliveryId, errorMessage(err));
    return 'retry';
  }
};
