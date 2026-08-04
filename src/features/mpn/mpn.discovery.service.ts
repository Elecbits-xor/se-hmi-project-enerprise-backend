import { logger } from '../../config/logger.js';
import type { TavilyClient, TavilySearchResult } from '../../shared/tavily.js';
import { extractCandidates } from './mpn.discovery.extract.js';
import { buildDiscoveryQueries, TRUSTED_SEARCH_DOMAINS } from './mpn.discovery.query.js';
import type { DiscoveryQuery } from './mpn.discovery.query.js';
import { byScoreDesc, confidenceOf, scoreCandidate } from './mpn.discovery.rank.js';
import type { RankedCandidate } from './mpn.discovery.rank.js';

/**
 * Description -> candidate MPNs. Used by the lookup service for request items
 * that carry a description but no MPN: search -> mine candidates -> rank by
 * corroboration.
 *
 * There is no verification stage — a candidate is never checked against the
 * catalog or re-confirmed by a second search — so every candidate is a lead
 * mined out of web text, never a proven match. `score`/`confidence` say how
 * corroborated a candidate is across the one result set gathered (see
 * mpn.discovery.rank.ts), not whether it has been shown to exist.
 *
 * Never throws: an unusable description, an unconfigured Tavily key, and a
 * failed search all yield an empty candidate list, so one bad item can't fail
 * the batch lookup it is part of.
 */

// Request tuning — code constants, not deployment config.
const SEARCH_MAX_RESULTS = 10;
/** Cap on how many candidates one description contributes, so a vague
 *  description mining hundreds of tokens can't flood the response. */
const MAX_CANDIDATES = 10;
/**
 * Shorter than the client default: this search sits on the critical path of a
 * user-facing lookup, so a stalled provider must fail fast and yield no
 * candidates rather than hold the whole batch response open.
 */
const SEARCH_TIMEOUT_MS = 8_000;

/**
 * Description -> candidates cache. Module-level ON PURPOSE: the controller is
 * the composition root and builds a fresh service per request, so a closure
 * cache would never be read twice. Keyed by the CLEANED query text, so
 * "10x 3.3V LDO" and "3.3V LDO" share an entry.
 *
 * Web search is by far the slowest thing in a lookup and a description->MPN
 * mapping is stable for hours, so this is the difference between a repeat BOM
 * upload costing a search per row and costing nothing.
 */
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 1_000;
const cache = new Map<string, { storedAt: number; candidates: RankedCandidate[] }>();

const cacheGet = (key: string): RankedCandidate[] | undefined => {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.storedAt > CACHE_TTL_MS) {
    cache.delete(key);
    return undefined;
  }
  return hit.candidates;
};

const cacheSet = (key: string, candidates: RankedCandidate[]): void => {
  // Insertion-ordered Map: the first key is the oldest, so evicting it is FIFO.
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { storedAt: Date.now(), candidates });
};

export interface MpnDiscoveryService {
  /** Whether web search is configured (else `discover` yields no candidates). */
  isConfigured(): boolean;
  /** Ranked candidate MPNs for a free-text description; `[]` when there are none. */
  discover(description: string): Promise<RankedCandidate[]>;
}

export const createMpnDiscoveryService = (deps: {
  client: TavilyClient;
}): MpnDiscoveryService => {
  const { client } = deps;

  /** One search; a failure means "no results", not a failed request. */
  const runSearch = async (query: DiscoveryQuery): Promise<TavilySearchResult[]> => {
    try {
      return await client.search(query.text, {
        maxResults: SEARCH_MAX_RESULTS,
        timeoutMs: SEARCH_TIMEOUT_MS,
        ...(query.scoped ? { includeDomains: TRUSTED_SEARCH_DOMAINS } : {}),
      });
    } catch (err) {
      logger.warn({ err, query: query.text }, 'mpn discovery search failed');
      return [];
    }
  };

  const discover = async (description: string): Promise<RankedCandidate[]> => {
    if (!client.isConfigured()) return [];

    // No queries means nothing searchable survived cleaning (e.g. a description
    // that was punctuation only) — skip the network rather than search for it.
    const { normalized, queries } = buildDiscoveryQueries(description);
    if (queries.length === 0) return [];

    const cached = cacheGet(normalized);
    if (cached) {
      logger.debug({ query: normalized }, 'mpn discovery cache hit');
      return cached;
    }

    const results = (await Promise.all(queries.map(runSearch))).flat();
    const ranked = extractCandidates(results)
      .map((candidate) => {
        const score = scoreCandidate(candidate.evidence);
        return { ...candidate, score, confidence: confidenceOf(score) };
      })
      .sort(byScoreDesc)
      .slice(0, MAX_CANDIDATES);

    // Cache even an empty result: a description that yields nothing yields
    // nothing on retry too, and re-searching it is pure latency.
    cacheSet(normalized, ranked);

    logger.info(
      { searchResults: results.length, returned: ranked.length },
      'mpn discovery complete',
    );
    return ranked;
  };

  return { isConfigured: client.isConfigured, discover };
};
