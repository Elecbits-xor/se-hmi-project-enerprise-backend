import { logger } from '../../config/logger.js';
import type { TavilyClient, TavilySearchResult } from '../../shared/tavily.js';
import { extractCandidates } from './mpn.discovery.extract.js';
import type { ExtractedCandidate } from './mpn.discovery.extract.js';
import { buildDiscoveryQuery } from './mpn.discovery.query.js';
import { byScoreDesc, confidenceOf, scoreCandidate } from './mpn.discovery.rank.js';
import type { RankedCandidate } from './mpn.discovery.rank.js';
import { TRUSTED_SEARCH_DOMAINS } from './mpn.tavily.helpers.js';

/**
 * Description -> candidate MPNs. Used by the lookup service for request items
 * that carry a description but no MPN: search -> mine candidates -> rank by
 * corroboration.
 *
 * Every candidate is a part number a trusted manufacturer/distributor product
 * page printed in its title (see mpn.discovery.extract.ts), so it is a real
 * spelling — but it is a lead, not a match for the description. `score`/
 * `confidence` say how corroborated a candidate is across the one result set
 * gathered (see mpn.discovery.rank.ts).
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

/**
 * Pure extract -> filter -> score -> rank -> cap, factored out so a caller
 * already holding search results (the MPN existence check, having just fetched
 * them) can mine candidates without paying for a second search. `keep` runs
 * before the cap, so a caller's filter can't be starved by candidates it would
 * have rejected. No I/O.
 */
export const rankCandidates = (
  results: TavilySearchResult[],
  keep: (candidate: ExtractedCandidate) => boolean = () => true,
): RankedCandidate[] =>
  extractCandidates(results)
    .filter(keep)
    .map((candidate) => {
      const score = scoreCandidate(candidate.evidence);
      return { ...candidate, score, confidence: confidenceOf(score) };
    })
    .sort(byScoreDesc)
    .slice(0, MAX_CANDIDATES);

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
    const ranked = rankCandidates(results);

    logger.info(
      { searchResults: results.length, returned: ranked.length },
      'mpn discovery complete',
    );
    return ranked;
  };

  return { discover };
};
