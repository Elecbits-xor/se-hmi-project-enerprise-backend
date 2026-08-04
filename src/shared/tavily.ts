import createError from 'http-errors';
import { env } from '../config/env.js';

/**
 * Thin, reusable Tavily search client. Owns the HTTP call, auth, timeout, and
 * the retry-once-on-transient policy — and nothing else. It knows nothing about
 * MPNs or any caller's matching rules, so any feature that needs web search
 * (the MPN existence check today, others later) builds its own logic on top of
 * `search`.
 *
 * Optional by design: when TAVILY_API_KEY is unset, `isConfigured()` is false
 * and `search` throws. Callers gate on `isConfigured()` first, or treat a throw
 * as "no result" for that query.
 */

export interface TavilySearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface TavilySearchOptions {
  /** Cap on results. Defaults to env `TAVILY_MAX_RESULTS`. */
  maxResults?: number;
  /** Restrict the search to these domains (Tavily `include_domains`). */
  includeDomains?: readonly string[];
  /** Ask Tavily to synthesize an answer. Off by default — we match raw results. */
  includeAnswer?: boolean;
  /**
   * Per-request timeout. Defaults to `REQUEST_TIMEOUT_MS`. Callers that are
   * latency-sensitive (a search on the critical path of a user request) pass a
   * shorter one so a stalled call fails fast instead of holding the response.
   */
  timeoutMs?: number;
}

export interface TavilyClient {
  /** Whether a Tavily key is configured (else `search` throws). */
  isConfigured(): boolean;
  /** Run one search; throws on a configuration or persistent transport failure. */
  search(query: string, opts?: TavilySearchOptions): Promise<TavilySearchResult[]>;
}

const TAVILY_URL = 'https://api.tavily.com/search';
// Client-owned request tuning (not deployment config): the default result cap
// and the per-request timeout that bounds a stalled call.
const DEFAULT_MAX_RESULTS = 10;
const REQUEST_TIMEOUT_MS = 15_000;

export const createTavilyClient = (): TavilyClient => {
  const isConfigured = (): boolean => Boolean(env.tavily.apiKey);

  const search = async (
    query: string,
    opts: TavilySearchOptions = {},
  ): Promise<TavilySearchResult[]> => {
    const apiKey = env.tavily.apiKey;
    if (!apiKey) throw createError(500, 'Tavily is not configured');

    const body: Record<string, unknown> = {
      query,
      max_results: opts.maxResults ?? DEFAULT_MAX_RESULTS,
      include_answer: opts.includeAnswer ?? false,
    };
    if (opts.includeDomains?.length) body.include_domains = opts.includeDomains;

    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      let res: Response;
      try {
        res = await fetch(TAVILY_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        lastErr = err; // network error / timeout — retry once
        continue;
      }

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

      // A client error (bad key, malformed query) won't improve on retry — fail
      // fast. Only 429 / 5xx are transient and worth a second attempt.
      if (res.status !== 429 && res.status < 500) {
        throw createError(502, `Tavily search failed (${res.status})`);
      }
      lastErr = createError(502, `Tavily search failed (${res.status})`);
    }
    throw createError(502, 'Tavily search failed', { cause: lastErr });
  };

  return { isConfigured, search };
};
