import { logger } from '../../config/logger.js';
import type { TavilyClient, TavilySearchResult } from '../../shared/tavily.js';
import { extractCandidates } from './mpn.discovery.extract.js';
import { buildDiscoveryQuery } from './mpn.discovery.query.js';
import { byScoreDesc, confidenceOf, scoreCandidate } from './mpn.discovery.rank.js';
import type { RankedCandidate } from './mpn.discovery.rank.js';
import { TRUSTED_SEARCH_DOMAINS } from './mpn.tavily.helpers.js';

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

export interface MpnDiscoveryService {
  /** Ranked candidate MPNs for a free-text description; `[]` when there are none. */
  discover(description: string): Promise<RankedCandidate[]>;
}

export const createMpnDiscoveryService = (deps: {
  client: TavilyClient;
}): MpnDiscoveryService => {
  const { client } = deps;

  /**
   * One search, always restricted to the trusted electronics domains. A failure
   * means "no results", not a failed request.
   */
  const runSearch = async (query: string): Promise<TavilySearchResult[]> => {
    try {
      return await client.search(query, {
        maxResults: SEARCH_MAX_RESULTS,
        timeoutMs: SEARCH_TIMEOUT_MS,
        includeDomains: TRUSTED_SEARCH_DOMAINS,
      });
    } catch (err) {
      logger.warn({ err, query }, 'mpn discovery search failed');
      return [];
    }
  };

  const discover = async (description: string): Promise<RankedCandidate[]> => {
    if (!client.isConfigured()) return [];

    // An empty query means nothing searchable survived cleaning (e.g. a
    // description that was punctuation only) — skip the network entirely.
    const query = buildDiscoveryQuery(description);
    if (!query) return [];

    const results = await runSearch(query);
    const ranked = extractCandidates(results)
      .map((candidate) => {
        const score = scoreCandidate(candidate.evidence);
        return { ...candidate, score, confidence: confidenceOf(score) };
      })
      .sort(byScoreDesc)
      .slice(0, MAX_CANDIDATES);

    logger.info(
      { searchResults: results.length, returned: ranked.length },
      'mpn discovery complete',
    );
    return ranked;
  };

  return { discover };
};
