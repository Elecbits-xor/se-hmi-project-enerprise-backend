import { logger } from '../../config/logger.js';
import { mapWithConcurrency } from '../../shared/helpers/helpers.js';
import type { TavilyClient, TavilySearchResult } from '../../shared/tavily.js';
import {
  basePart,
  isSearchableMpn,
  isTrustedPartPage,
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
 * `verify` hands back every page it fetched while checking each MPN, not just the
 * confirm/deny bit — the service mines those for Tier-3 fallback candidates on a
 * miss, so a miss doesn't have to pay for a second, separate search of the same
 * MPN text. Callers that only care about the match should read `.confirmed`.
 *
 * Optional: when TAVILY_API_KEY is unset, `verify` is a no-op (catalog misses
 * stay match:false). Never throws — a search failure is treated as "not
 * confirmed" for that MPN, logged, and the rest continue.
 */

// Max concurrent Tavily searches when confirming a batch of catalog misses.
const CONCURRENCY = 8;

export interface TavilyVerifyResult {
  confirmed: boolean;
  /**
   * Every result page gathered while checking this MPN (the scoped, open-web,
   * and base-part searches, whichever ran). Meaningful only when `confirmed` is
   * false — a confirmed MPN's pages add nothing a caller needs.
   */
  results: TavilySearchResult[];
}

export interface TavilyVerifier {
  /** Whether a Tavily key is configured (else `verify` is a no-op). */
  isConfigured(): boolean;
  /** Given normalized (lowercased) MPN keys, verify each and return what was found. */
  verify(lowerMpns: string[]): Promise<Map<string, TavilyVerifyResult>>;
}

/**
 * True if any result carries the exact MPN token on a trusted source AND on a
 * page about that one part. The last condition is what stops a category or
 * family page — whose title IS the searched token — reading as proof (see
 * `isSpecificPartUrl`).
 */
const hasTrustedTokenHit = (results: TavilySearchResult[], mpn: string): boolean =>
  results.some((r) => matchLocations(r, mpn).length > 0 && isTrustedPartPage(r.url));

/** Confirm one (already-normalized) MPN exists on a trusted source. */
const verifyOne = async (
  client: TavilyClient,
  mpn: string,
): Promise<TavilyVerifyResult> => {
  if (!isSearchableMpn(mpn)) return { confirmed: false, results: [] }; // garbage never reaches the network

  // 1. Domain-scoped search — ask only the trusted electronics sources. Far more
  //    reliable than an open-web search for a bare MPN.
  const scoped = await client.search(`"${mpn}"`, {
    includeDomains: TRUSTED_SEARCH_DOMAINS,
  });
  if (hasTrustedTokenHit(scoped, mpn)) return { confirmed: true, results: scoped };

  // 2. Open-web fallback — catches trusted sources outside the curated list.
  const open = await client.search(`"${mpn}"`);
  if (hasTrustedTokenHit(open, mpn))
    return { confirmed: true, results: [...scoped, ...open] };

  // 3. Base-part fallback — distributors list reel variants under the base part
  //    ("smbj5.0a/tr7" as "smbj5.0a"). Only runs when the exact searches fail.
  const base = basePart(mpn);
  const baseHits = base
    ? await client.search(`"${base}"`, { includeDomains: TRUSTED_SEARCH_DOMAINS })
    : [];
  if (base && hasTrustedTokenHit(baseHits, base)) {
    return { confirmed: true, results: [...scoped, ...open, ...baseHits] };
  }

  return { confirmed: false, results: [...scoped, ...open, ...baseHits] };
};

export const createTavilyVerifier = (deps: { client: TavilyClient }): TavilyVerifier => {
  const { client } = deps;

  const verify = async (
    lowerMpns: string[],
  ): Promise<Map<string, TavilyVerifyResult>> => {
    const out = new Map<string, TavilyVerifyResult>();
    if (!client.isConfigured() || lowerMpns.length === 0) return out;

    await mapWithConcurrency(lowerMpns, CONCURRENCY, async (key) => {
      try {
        out.set(key, await verifyOne(client, key));
      } catch (err) {
        // A search failure means "not confirmed" for this MPN, not a hard error.
        logger.warn({ err, mpn: key }, 'tavily MPN check failed');
        out.set(key, { confirmed: false, results: [] });
      }
    });

    const confirmedCount = [...out.values()].filter((r) => r.confirmed).length;
    logger.info(
      { requested: lowerMpns.length, confirmed: confirmedCount },
      'tavily MPN fallback complete',
    );
    return out;
  };

  return { isConfigured: client.isConfigured, verify };
};
