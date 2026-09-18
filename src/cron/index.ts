import { logger } from '../config/logger.js';
import type { CronJob } from './cronJob.js';

/**
 * The set of scheduled jobs started with the server — the `workers/index.ts` registry, for work
 * that runs at a time rather than on a poll loop. A feature builds its job and registers it here;
 * server.ts starts them all after `app.listen` and stops them on graceful shutdown, so the boot
 * sequence gains one line per job rather than its own lifecycle plumbing.
 *
 * **Every instance runs every job.** There is no leader election here, so a job must be safe to
 * run N times — idempotent by a unique key, or serialised with an advisory lock, the way the
 * webhook and the registered-address insert already are. That is a deliberate trade: the
 * alternative is a scheduler outside the app, which the repo alone cannot guarantee is deployed.
 */
const registry: CronJob[] = [];

export const registerCron = (job: CronJob): void => {
  registry.push(job);
};

export const startCrons = (): void => {
  for (const job of registry) job.start();
};

/** Stop all scheduled jobs. Safe to call when none were registered. */
export const stopCrons = async (): Promise<void> => {
  await Promise.all(registry.map((job) => job.stop()));
  logger.info({ count: registry.length }, 'cron jobs stopped');
};

export { createCronJob, type CronJob } from './cronJob.js';
