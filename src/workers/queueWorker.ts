import { logger } from '../config/logger.js';

/**
 * A generic background worker: a poll loop that repeatedly runs `tick` until
 * stopped. Reusable for any queue-draining job (component enrichment today,
 * others later) — it owns the lifecycle (start, idle backoff, graceful drain)
 * and knows nothing about what the work actually is.
 *
 * `tick` performs ONE unit of work (typically: claim a batch, process it) and
 * returns how many items it handled:
 *   - 0            -> queue was empty; sleep `pollIntervalMs`, then try again.
 *   - > 0          -> there may be more; loop again immediately to drain a
 *                     backlog fast rather than trickle one batch per interval.
 * A throw from `tick` is logged and treated like an idle tick (back off, keep
 * running) — one bad batch must never kill the loop.
 */
export interface QueueWorker {
  readonly name: string;
  start(): void;
  /** Stop claiming and wait for the in-flight tick to finish (graceful). */
  stop(): Promise<void>;
}

export const createQueueWorker = (opts: {
  name: string;
  pollIntervalMs: number;
  tick: () => Promise<number>;
}): QueueWorker => {
  const { name, pollIntervalMs, tick } = opts;
  let running = false;
  let loopDone: Promise<void> | undefined;

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      // Never hold the process open just for an idle timer.
      t.unref();
    });

  const loop = async (): Promise<void> => {
    logger.info({ worker: name }, 'worker started');
    while (running) {
      try {
        const handled = await tick();
        if (handled === 0) await sleep(pollIntervalMs);
      } catch (err) {
        logger.error({ worker: name, err }, 'worker tick failed');
        await sleep(pollIntervalMs);
      }
    }
    logger.info({ worker: name }, 'worker stopped');
  };

  return {
    name,
    start() {
      if (running) return; // idempotent
      running = true;
      loopDone = loop();
    },
    async stop() {
      running = false;
      await loopDone; // let the current tick complete before returning
    },
  };
};
