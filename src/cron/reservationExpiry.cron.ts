import { logger } from '../config/logger.js';
import type { DbClient } from '../db/client.js';
import { releaseExpiredReservations } from '../features/stock/index.js';
import { createCronJob, type CronJob } from './cronJob.js';

/**
 * The nightly reservation expiry: release every stock reservation whose "hold until" date has
 * passed, so stock nobody extended goes back to being free for other projects.
 *
 * 00:05 in India — just after the day turns, so a reservation held until 30 Nov is held through
 * the whole of the 30th and released in the first minutes of the 1st.
 *
 * **Safe with several instances.** Every instance fires its own schedule; the release only matches
 * rows still `active`, so the second instance to reach a row finds it released and skips it. No
 * advisory lock is needed for that, and none is taken.
 *
 * **Catches up.** `runOnStart` covers a process that was down at 00:05, and the query asks "is the
 * date behind today", not "was it yesterday", so a missed night is released on the next run.
 */
const NIGHTLY_SCHEDULE = '5 0 * * *';
const SCHEDULE_TIMEZONE = 'Asia/Kolkata';

export const createReservationExpiryCron = (db: DbClient): CronJob =>
  createCronJob({
    name: 'reservation-expiry',
    schedule: NIGHTLY_SCHEDULE,
    timezone: SCHEDULE_TIMEZONE,
    runOnStart: true,
    run: async () => {
      await releaseExpiredReservations({ db, log: logger });
    },
  });
