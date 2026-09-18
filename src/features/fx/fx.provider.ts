import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

/**
 * The outside world's opinion of what a currency is worth, behind one seam.
 *
 * Only the nightly worker calls this. Everything else reads the stored rate, so a request never
 * waits on a third party and two conversions of the same amount on the same day agree.
 *
 * The default provider (Frankfurter, which republishes the European Central Bank's daily
 * reference rates) needs no API key, which is why it is the default: a deployment with nothing
 * configured still gets real rates. It publishes on TARGET working days only and answers with the
 * date the rate belongs to — we store that date rather than "today", so a Saturday fetch files
 * Friday's rate under Friday, where it belongs.
 *
 * These are MID-MARKET rates. What a bank or a payment provider actually gives on a conversion is
 * a percent or two worse; that spread is a pricing decision, deliberately not baked in here.
 */

/** One rate, as the provider reported it. */
export type FetchedRate = {
  fromCurrency: string;
  toCurrency: string;
  /** Decimal STRING, never a float — this multiplies money. */
  rate: string;
  /** The day the rate belongs to (`YYYY-MM-DD`), per the provider. */
  asOf: string;
  source: string;
  raw: unknown;
};

// Long enough for a slow public endpoint, short enough that a hung call cannot hold the worker
// past its next tick. Lives here, with the client that owns it, rather than in env (CLAUDE.md §5).
const REQUEST_TIMEOUT_MS = 10_000;

/** A rate must be a positive, finite number — a provider answering `0` or `null` must not be
 *  stored, because every conversion downstream would silently become zero. */
const isUsableRate = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const isIsoDate = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

/**
 * Fetch one pair. Returns `undefined` rather than throwing when the provider is unreachable or
 * answers something unusable: a missing rate leaves yesterday's row in place, which is a far
 * better outcome than storing a number nobody can vouch for.
 */
export const fetchRate = async (
  fromCurrency: string,
  toCurrency: string,
): Promise<FetchedRate | undefined> => {
  const url = `${env.fx.baseUrl}/latest?from=${encodeURIComponent(fromCurrency)}&to=${encodeURIComponent(toCurrency)}`;

  // Everything below can THROW, not just answer badly: DNS failure, a refused connection, a TLS
  // error, the timeout firing, a proxy's HTML error page failing to parse, a malformed base URL.
  // All of them mean the same thing here — no rate today — and the caller's contract is that it
  // gets `undefined` and keeps yesterday's row.
  let body: unknown;
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      logger.warn(
        { status: response.status, url },
        'fx provider answered with an error status',
      );
      return undefined;
    }
    body = await response.json();
  } catch (err) {
    logger.warn({ err, url }, 'fx provider unreachable');
    return undefined;
  }

  if (typeof body !== 'object' || body === null) return undefined;

  const payload = body as { rates?: Record<string, unknown>; date?: unknown };
  const rate = payload.rates?.[toCurrency];
  if (!isUsableRate(rate)) return undefined;

  return {
    fromCurrency,
    toCurrency,
    // `toString()` on the parsed number, so what we store is exactly what was sent.
    rate: String(rate),
    // The provider's own date when it gives one — that is the day the rate describes.
    asOf: isIsoDate(payload.date) ? payload.date : istDate(new Date()),
    source: providerHost(),
    raw: body,
  };
};

/** The provider's host, for the stored `source`. Falls back to the raw value rather than throwing
 *  on a malformed base URL — a label must never be the thing that fails a fetch. */
const providerHost = (): string => {
  try {
    return new URL(env.fx.baseUrl).host;
  } catch {
    return env.fx.baseUrl;
  }
};

/**
 * Today's date in IST, as `YYYY-MM-DD`.
 *
 * The fallback when a provider dates nothing, and the business day the nightly job is scheduled
 * against. The server runs in UTC, so "today" has to be asked of a timezone explicitly or a job
 * running at 23:45 IST would file its rate under yesterday.
 */
export const istDate = (at: Date): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
