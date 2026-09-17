import cron, { type ScheduledTask } from 'node-cron';
import { logger } from '../config/logger.js';

/**
 * A generic SCHEDULED job: work that runs at a TIME, as opposed to a `queueWorker`, which runs on
 * an interval until its queue is empty. "Drain the backlog" and "refresh the rate at 23:45" are
 * different requirements, and expressing the second as a poll loop asking "is it 23:45 yet?" is an
 * imitation of a schedule rather than one.
 *
 * Like `queueWorker`, this owns the lifecycle — schedule, catch-up, graceful stop — and knows
 * nothing about the work itself.
 *
 * **The timezone is required, not optional.** The server runs in UTC, so a schedule written for a
 * business hour somewhere else silently fires at the wrong time; making the caller name the zone
 * is what stops "23:45" from meaning 05:15 IST.
 *
 * **`runOnStart` exists because a schedule only fires while the process is alive.** A deploy or an
 * outage across the scheduled minute would otherwise skip that run entirely, with nothing to
 * notice it. A job that is idempotent — and one that writes a row keyed by day is — can simply run
 * once at boot and do nothing when the work is already done.
 *
 * A throw is logged and swallowed: one bad run must never take the process down, and the next
 * occurrence must still fire.
 */
export interface CronJob {
  readonly name: string;
  start(): void;
  /** Stop firing. Resolves once the schedule is torn down. */
  stop(): Promise<void>;
}

export const createCronJob = (opts: {
  name: string;
  /** Standard five-field cron expression, e.g. '45 23 * * *'. */
  schedule: string;
  /** IANA zone the expression is written in, e.g. 'Asia/Kolkata'. */
  timezone: string;
  /** Also run once when the job starts, to cover a process that was down at the scheduled time. */
  runOnStart?: boolean;
  run: () => Promise<void>;
}): CronJob => {
  const { name, schedule, timezone, runOnStart = false, run } = opts;
  let task: ScheduledTask | undefined;

  const runSafely = async (trigger: 'schedule' | 'startup'): Promise<void> => {
    try {
      await run();
    } catch (err) {
      logger.error({ err, job: name, trigger }, 'cron job failed');
    }
  };

  return {
    name,
    start(): void {
      if (task) return; // already scheduled
      task = cron.schedule(schedule, () => void runSafely('schedule'), { timezone });
      logger.info({ job: name, schedule, timezone }, 'cron job scheduled');
      if (runOnStart) void runSafely('startup');
    },
    async stop(): Promise<void> {
      if (!task) return;
      // The schedule holds a timer, so it keeps the event loop alive until it is torn down.
      await task.destroy();
      task = undefined;
      logger.info({ job: name }, 'cron job stopped');
    },
  };
};
