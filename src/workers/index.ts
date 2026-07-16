import { logger } from '../config/logger.js';
import type { QueueWorker } from './queueWorker.js';

/**
 * The set of background workers started with the server. A feature builds its
 * worker (a createQueueWorker instance) and registers it here; server.ts starts
 * them all after `app.listen` and drains them on graceful shutdown — no
 * per-worker plumbing in the boot sequence.
 */
const registry: QueueWorker[] = [];

export const registerWorker = (worker: QueueWorker): void => {
  registry.push(worker);
};

export const startWorkers = (): void => {
  for (const worker of registry) worker.start();
};

/** Stop all workers, waiting for in-flight ticks to finish (graceful). */
export const stopWorkers = async (): Promise<void> => {
  await Promise.all(registry.map((worker) => worker.stop()));
  logger.info({ count: registry.length }, 'workers stopped');
};
