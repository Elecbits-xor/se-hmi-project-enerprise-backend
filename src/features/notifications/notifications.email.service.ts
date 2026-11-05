import {
  EMAIL_LEASE_SECONDS,
  EMAIL_MAX_ATTEMPTS,
  PERMANENT_SES_ERRORS,
} from './notifications.constants.js';
import type { DeliveryOutcome, EmailDeps, EmailJob } from './notifications.types.js';

/**
 * The email Lambda's core — send one queued notification email and record the outcome. Pure
 * orchestration over an injected repository and sender, so it can be exercised with stubs.
 *
 * The outcome tells the handler what to say to SQS: `retry` is the only one that hands the job
 * back for redelivery; every other outcome is final and the message is acknowledged.
 */

const errorName = (err: unknown): string =>
  err instanceof Error ? err.name : 'UnknownError';
const errorMessage = (err: unknown): string =>
  err instanceof Error ? `${err.name}: ${err.message}` : String(err);

export const deliverEmail = async (
  job: EmailJob,
  deps: EmailDeps,
): Promise<DeliveryOutcome> => {
  const message = { to: job.to, subject: job.subject, html: job.html, text: job.text };
  const { deliveryId } = job;
  // A fixed address has no row to claim or mark: send it, and let SQS's redelivery limit bound
  // the retries a row's attempt count would otherwise.
  if (!deliveryId) {
    try {
      await deps.send(message);
      return 'sent';
    } catch (err) {
      return PERMANENT_SES_ERRORS.has(errorName(err)) ? 'failed' : 'retry';
    }
  }

  // Already sent, or another invocation holds it: SQS handed us a duplicate.
  const claim = await deps.repo.claimDelivery(deliveryId, EMAIL_LEASE_SECONDS);
  if (!claim) return 'skipped';

  let messageId: string | undefined;
  try {
    messageId = await deps.send(message);
  } catch (err) {
    if (
      PERMANENT_SES_ERRORS.has(errorName(err)) ||
      claim.attempts >= EMAIL_MAX_ATTEMPTS
    ) {
      await deps.repo.markFailed(deliveryId, errorMessage(err));
      return 'failed';
    }
    await deps.repo.releaseDelivery(deliveryId, errorMessage(err));
    return 'retry';
  }

  // Outside the send's try: SES has accepted the email, so a failed status write must never be
  // read as a failed send — retrying it would mail the same person twice.
  try {
    await deps.repo.markSent(deliveryId, messageId ?? null);
    return 'sent';
  } catch {
    return 'unrecorded';
  }
};
