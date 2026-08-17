import type { Request } from 'express';
import createError from 'http-errors';
import { DEFAULT_PAYMENT_CURRENCY, FX_RATES_TO_INR } from '../constants/constants.js';

/**
 * Shared, dependency-free HTTP helpers usable by any feature's controllers.
 */

/**
 * FX rate to convert an amount in `from` currency into the settlement currency (INR).
 * Config-backed stand-in (FX_RATES_TO_INR) — TODO: replace with an `fx_rates` table
 * refreshed by a scheduled job. THROWS (422) when no rate is configured, so money is never
 * silently mis-converted (e.g. a USD price billed as if it were INR).
 */
export const fxRateToInr = (from: string): number => {
  const code = from.trim().toUpperCase();
  if (code === DEFAULT_PAYMENT_CURRENCY) return 1;
  const rate = FX_RATES_TO_INR[code];
  if (rate == null) {
    throw createError(
      422,
      `No FX rate configured for ${code} -> ${DEFAULT_PAYMENT_CURRENCY}`,
      { code: 'FX_RATE_MISSING' },
    );
  }
  return rate;
};

/**
 * Extract the raw Bearer access token from a request's Authorization header,
 * throwing 401 when it's missing or malformed. Used by routes that need the token
 * string itself (e.g. Cognito global sign-out and change-password).
 */
export const bearerToken = (req: Request): string => {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    throw createError(401, 'Missing or malformed Authorization header');
  }
  return header.slice('Bearer '.length).trim();
};

/**
 * Canonical UUID format check, shared so controllers/middleware validating a path
 * id don't each re-declare the same regex (and can't drift apart).
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: string): boolean => UUID_RE.test(value);

export const normalizeMpn = (mpn: string): string => mpn.trim().toLowerCase();

/**
 * Normalise an organization name into its unique slug (lowercase, hyphenated). The slug is the
 * signup dedupe key, so anything that creates an org (self-serve signup, invited-vendor
 * onboarding) must derive it the same way — hence one shared helper. Returns '' for a name
 * with no letters/digits, which callers reject.
 */
export const slugify = (name: string): string =>
  name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

/**
 * Serialize an embedding for a `::vector` parameter. pgvector has no binding type
 * in `pg` — a vector travels as the text literal `'[a,b,c]'` and is cast in SQL —
 * so every caller that writes or queries one needs this same shape.
 */
export const toVectorLiteral = (values: number[]): string => `[${values.join(',')}]`;

/**
 * Run `fn` over `items` with at most `limit` in flight, preserving input order in
 * the result. Used to pace calls to rate-limited external APIs (the MPN existence
 * check and the discovery fan-out both need the same bound).
 */
export const mapWithConcurrency = async <T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> => {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i] as T, i);
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker),
  );
  return out;
};
