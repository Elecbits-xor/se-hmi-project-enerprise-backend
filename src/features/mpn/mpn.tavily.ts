import { logger } from '../../config/logger.js';
import {
  createTavilyClient,
  type TavilyClient,
  type TavilySearchResult,
} from '../../shared/tavily.js';
import {
  basePart,
  classifyDomain,
  isOctopartUrl,
  isSearchableMpn,
  matchLocations,
  TRUSTED_SEARCH_DOMAINS,
} from './mpn.tavily.helpers.js';

/**
 * Web-based MPN existence check — the Tier-2 fallback for MPNs the components
 * catalog doesn't carry. Built on the shared Tavily client (src/shared/tavily.ts):
 * for each MPN it runs a search scoped to trusted distributor / manufacturer /
 * Octopart domains and confirms existence by an EXACT-TOKEN match (no LLM, fully
 * deterministic). It confirms EXISTENCE ONLY — make/description come from the
 * catalog, not here.
 *
 * MPNs arrive already normalized (the shared `normalizeMpn`: trimmed, lowercased),
 * so nothing here re-normalizes; it only validates before hitting the network.
 *
 * Optional: when TAVILY_API_KEY is unset, `verify` is a no-op (catalog misses
 * stay match:false). Never throws — a search failure is treated as "not
 * confirmed" for that MPN, logged, and the rest continue.
 */

const TRUSTED_FOR_EXISTENCE = new Set<string>(['manufacturer', 'distributor']);
// Max concurrent Tavily searches when confirming a batch of catalog misses.
const CONCURRENCY = 8;

export interface TavilyVerifier {
  /** Whether a Tavily key is configured (else `verify` is a no-op). */
  isConfigured(): boolean;
  /** Given normalized (lowercased) MPN keys, return the subset confirmed on a trusted source. */
  verify(lowerMpns: string[]): Promise<Set<string>>;
}

/** True if any result carries the exact MPN token on a trusted source. */
const hasTrustedTokenHit = (results: TavilySearchResult[], mpn: string): boolean =>
  results.some(
    (r) =>
      matchLocations(r, mpn).length > 0 &&
      (TRUSTED_FOR_EXISTENCE.has(classifyDomain(r.url)) || isOctopartUrl(r.url)),
  );

/** Confirm one (already-normalized) MPN exists on a trusted source. */
const verifyOne = async (client: TavilyClient, mpn: string): Promise<boolean> => {
  if (!isSearchableMpn(mpn)) return false; // garbage never reaches the network

  // 1. Domain-scoped search — ask only the trusted electronics sources. Far more
  //    reliable than an open-web search for a bare MPN.
  const scoped = await client.search(`"${mpn}"`, {
    includeDomains: TRUSTED_SEARCH_DOMAINS,
  });
  if (hasTrustedTokenHit(scoped, mpn)) return true;

  // 2. Open-web fallback — catches trusted sources outside the curated list.
  const open = await client.search(`"${mpn}"`);
  if (hasTrustedTokenHit(open, mpn)) return true;

  // 3. Base-part fallback — distributors list reel variants under the base part
  //    ("smbj5.0a/tr7" as "smbj5.0a"). Only runs when the exact searches fail.
  const base = basePart(mpn);
  if (base) {
    const baseHits = await client.search(`"${base}"`, {
      includeDomains: TRUSTED_SEARCH_DOMAINS,
    });
    if (hasTrustedTokenHit(baseHits, base)) return true;
  }

  return false;
};

/** Run `fn` over `items` with at most `limit` in flight (paces the API calls). */
const mapWithConcurrency = async <T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> => {
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      await fn(items[i] as T);
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker),
  );
};

export const createTavilyVerifier = (): TavilyVerifier => {
  const client = createTavilyClient();

  const verify = async (lowerMpns: string[]): Promise<Set<string>> => {
    const confirmed = new Set<string>();
    if (!client.isConfigured() || lowerMpns.length === 0) return confirmed;

    await mapWithConcurrency(lowerMpns, CONCURRENCY, async (key) => {
      try {
        if (await verifyOne(client, key)) confirmed.add(key);
      } catch (err) {
        // A search failure means "not confirmed" for this MPN, not a hard error.
        logger.warn({ err, mpn: key }, 'tavily MPN check failed');
      }
    });

    logger.info(
      { requested: lowerMpns.length, confirmed: confirmed.size },
      'tavily MPN fallback complete',
    );
    return confirmed;
  };

  return { isConfigured: client.isConfigured, verify };
};
