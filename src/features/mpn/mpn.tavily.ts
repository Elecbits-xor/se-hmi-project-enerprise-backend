import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import {
  basePart,
  classifyDomain,
  isOctopartUrl,
  matchLocations,
  validateMpn,
  TRUSTED_SEARCH_DOMAINS,
  type SearchResult,
} from './mpn.tavily.helpers.js';

/**
 * Web-based MPN existence check — the Tier-2 fallback for MPNs the components
 * catalog doesn't carry. For each MPN it runs a Tavily search scoped to trusted
 * distributor / manufacturer / Octopart domains and confirms existence by an
 * EXACT-TOKEN match (no LLM, fully deterministic). It confirms EXISTENCE ONLY —
 * make/description come from the catalog, not here.
 *
 * Optional: when TAVILY_API_KEY is unset, `verify` is a no-op (catalog misses
 * stay match:false). Never throws — a search failure is treated as "not
 * confirmed" for that MPN, logged, and the rest continue.
 */

const TAVILY_URL = 'https://api.tavily.com/search';
const TRUSTED_FOR_EXISTENCE = new Set<string>(['manufacturer', 'distributor']);

export interface TavilyVerifier {
  /** Whether a Tavily key is configured (else `verify` is a no-op). */
  isConfigured(): boolean;
  /** Given lowercased MPN keys, return the subset confirmed on a trusted source. */
  verify(lowerMpns: string[]): Promise<Set<string>>;
}

interface TavilyOpts {
  maxResults: number;
  includeDomains?: readonly string[];
}

/** Run one Tavily search. Retries once on a transient status; throws otherwise. */
const tavilySearch = async (
  apiKey: string,
  query: string,
  opts: TavilyOpts,
): Promise<SearchResult[]> => {
  const body: Record<string, unknown> = {
    query,
    max_results: opts.maxResults,
    include_answer: false,
  };
  if (opts.includeDomains?.length) body.include_domains = opts.includeDomains;

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(TAVILY_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(env.tavily.timeoutMs),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          results?: { title?: string; url?: string; content?: string }[];
        };
        return (data.results ?? []).map((r) => ({
          title: r.title ?? '',
          url: r.url ?? '',
          snippet: r.content ?? '',
        }));
      }
      // Retry once on transient (429 / 5xx); bail on client errors (bad key etc.).
      if (res.status !== 429 && res.status < 500) {
        throw new Error(`Tavily returned ${res.status}`);
      }
      lastErr = new Error(`Tavily returned ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
};

/** True if any result carries the exact MPN token on a trusted source. */
const hasTrustedTokenHit = (results: SearchResult[], mpn: string): boolean =>
  results.some(
    (r) =>
      matchLocations(r, mpn).length > 0 &&
      (TRUSTED_FOR_EXISTENCE.has(classifyDomain(r.url)) || isOctopartUrl(r.url)),
  );

/** Confirm one MPN exists on a trusted source. */
const verifyOne = async (apiKey: string, raw: string): Promise<boolean> => {
  const { ok, normalized: mpn } = validateMpn(raw);
  if (!ok) return false; // garbage never reaches the network

  // 1. Domain-scoped search — ask only the trusted electronics sources. Far more
  //    reliable than an open-web search for a bare MPN.
  const scoped = await tavilySearch(apiKey, `"${mpn}"`, {
    maxResults: env.tavily.maxResults,
    includeDomains: TRUSTED_SEARCH_DOMAINS,
  });
  if (hasTrustedTokenHit(scoped, mpn)) return true;

  // 2. Open-web fallback — catches trusted sources outside the curated list.
  const open = await tavilySearch(apiKey, `"${mpn}"`, {
    maxResults: env.tavily.maxResults,
  });
  if (hasTrustedTokenHit(open, mpn)) return true;

  // 3. Base-part fallback — distributors list reel variants under the base part
  //    ("SMBJ5.0A/TR7" as "SMBJ5.0A"). Only runs when the exact searches fail.
  const base = basePart(mpn);
  if (base) {
    const baseHits = await tavilySearch(apiKey, `"${base}"`, {
      maxResults: env.tavily.maxResults,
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
  const isConfigured = (): boolean => Boolean(env.tavily.apiKey);

  const verify = async (lowerMpns: string[]): Promise<Set<string>> => {
    const apiKey = env.tavily.apiKey;
    const confirmed = new Set<string>();
    if (!apiKey || lowerMpns.length === 0) return confirmed;

    await mapWithConcurrency(lowerMpns, env.tavily.concurrency, async (key) => {
      try {
        if (await verifyOne(apiKey, key)) confirmed.add(key);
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

  return { isConfigured, verify };
};
