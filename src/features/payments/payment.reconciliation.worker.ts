import type { DbClient } from '../../db/client.js';
import { createQueueWorker, type QueueWorker } from '../../workers/queueWorker.js';
import { createReconciliationService } from './payment.reconciliation.service.js';
import { createPaymentProvider } from './providers/index.js';

/**
 * The payment-reconciliation worker: one instance of the generic queueWorker whose tick is
 * a periodic sweep (not a queue drain), so `tick` always returns 0 and the loop idle-sleeps
 * `POLL_INTERVAL_MS` between runs. Each sweep re-checks stuck payments against the provider
 * and expires unpaid orders. See docs/12 and payment.reconciliation.service.ts.
 */
const POLL_INTERVAL_MS = 60_000; // sweep once a minute
const STALE_MINUTES = 10; // re-check payments untouched for at least this long

export const createReconciliationWorker = (db: DbClient): QueueWorker => {
  const provider = createPaymentProvider();
  const service = createReconciliationService({ db, provider });

  const tick = async (): Promise<number> => {
    if (!provider.isConfigured()) return 0; // payments not configured — nothing to do
    await service.reconcileStuckPayments(STALE_MINUTES);
    await service.expireOrders();
    return 0; // periodic sweep — always idle-sleep, then run again
  };

  return createQueueWorker({
    name: 'payment-reconciliation',
    pollIntervalMs: POLL_INTERVAL_MS,
    tick,
  });
};
