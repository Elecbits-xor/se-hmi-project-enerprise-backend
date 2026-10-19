import type { Request } from 'express';
import createError from 'http-errors';

/**
 * Shared, dependency-free HTTP helpers usable by any feature's controllers.
 */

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
 * A distributor link made absolute. DigiKey returns some as protocol-relative ("//mm.digikey.com/…"),
 * which a browser follows but a URL check rejects, so a lookup that prefilled one left a form that
 * could not be saved. Distributor links are all served over https.
 */
export const absoluteUrl = <T extends string | null | undefined>(url: T): T =>
  (typeof url === 'string' && url.startsWith('//') ? `https:${url}` : url) as T;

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
