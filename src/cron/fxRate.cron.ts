import type { DbClient } from '../db/client.js';
import {
  createFxRepository,
  createFxService,
  FX_FROM_CURRENCY,
  FX_TO_CURRENCY,
  istDate,
} from '../features/fx/index.js';
import { createCronJob, type CronJob } from './cronJob.js';

/**
 * The nightly FX refresh: fetch USD -> INR once a day and store it, so nothing else ever calls a
 * rate provider. Screens and the charge both read the stored row.
 *
 * 23:45 in India — after the day's reference rates are published, and before midnight, so the row
 * is filed under the day it describes.
 *
 * **Safe with several instances.** Each one fires its own schedule, so the work is made idempotent
 * rather than exclusive: `unique (from_currency, to_currency, as_of)` means only the first writes a
 * row and the rest store nothing. There is deliberately NO advisory lock — it would have to be held
 * across a third-party HTTP call, parking a pooled connection `idle in transaction` for as long as
 * the provider takes, and it would prevent neither the duplicate fetch nor a duplicate row. The
 * unique key already does the only job that matters.
 */
const NIGHTLY_SCHEDULE = '45 23 * * *';
const SCHEDULE_TIMEZONE = 'Asia/Kolkata';

/** Fetch and store today's rate unless it is already stored. Callable from anywhere. */
export const refreshFxRate = async (db: DbClient): Promise<void> => {
  const today = istDate(new Date());
  const existing = await createFxRepository(db).findRate(
    FX_FROM_CURRENCY,
    FX_TO_CURRENCY,
    today,
  );
  // Skips the work when today's rate is already in. Note this is an EXACT date match, so on a
  // weekend — when the newest published rate is still Friday's — a restart does re-fetch and then
  // stores nothing. One free call, and the alternative (treating any recent row as "done") would
  // silently skip a day the provider had in fact published.
  if (existing?.asOf === today) return;

  // No transaction: this is a single idempotent insert guarded by a unique key, and wrapping the
  // provider call in one would hold a pooled connection open for the length of an HTTP request.
  await createFxService({ repo: createFxRepository(db) }).refreshRate();
};

export const createFxRateCron = (db: DbClient): CronJob =>
  createCronJob({
    name: 'fx-rate-refresh',
    schedule: NIGHTLY_SCHEDULE,
    timezone: SCHEDULE_TIMEZONE,
    // A deploy across 23:45 would otherwise skip the day silently; this is a no-op when the row
    // is already there, which is the usual case.
    runOnStart: true,
    run: () => refreshFxRate(db),
  });
