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
}

export interface TavilyClient {
  /** Whether a Tavily key is configured (else `search` throws). */
  isConfigured(): boolean;
  /** Run one search; throws on a configuration or persistent transport failure. */
  search(query: string, opts?: TavilySearchOptions): Promise<TavilySearchResult[]>;
}

const TAVILY_URL = 'https://api.tavily.com/search';

export const createTavilyClient = (): TavilyClient => {
  const isConfigured = (): boolean => Boolean(env.tavily.apiKey);

  const search = async (
    query: string,
    opts: TavilySearchOptions = {},
  ): Promise<TavilySearchResult[]> => {
    const apiKey = env.tavily.apiKey;
    if (!apiKey) throw new Error('Tavily is not configured (TAVILY_API_KEY unset)');

    const body: Record<string, unknown> = {
      query,
      max_results: opts.maxResults ?? env.tavily.maxResults,
      include_answer: opts.includeAnswer ?? false,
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

  return { isConfigured, search };
};
