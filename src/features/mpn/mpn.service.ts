import { logger } from '../../config/logger.js';
import { mapWithConcurrency, normalizeMpn } from '../../shared/helpers/helpers.js';
import type { MpnDiscoveryService } from './mpn.discovery.service.js';
import type { RankedCandidate } from './mpn.discovery.rank.js';
import { toLookupResponse } from './mpn.dto.js';
import type { ComponentRow, MpnRepository } from './mpn.repository.js';
import type { MpnLookupItem } from './mpn.schema.js';
import type { TavilyVerifier } from './mpn.tavily.js';
import type { MpnLookupResponse } from './mpn.types.js';

/**
 * MPN lookup business logic. Factory function + DI. Each request item takes one
 * of two paths, decided by whether it carries an MPN:
 *
 *   MPN given     1. the components catalog (authoritative; the only source of
 *                    make/description),
 *                 2. for catalog misses, a Tavily search confirming EXISTENCE
 *                    ONLY on a trusted distributor/manufacturer/Octopart domain.
 *
 *   MPN missing   the description is mined for candidate MPNs (discovery). Those
 *                 are leads, never confirmed matches — see mpn.discovery.rank.ts.
 *
 * `repo` is optional so the lookup still works web-only when the catalog is
 * disabled/unreachable (the controller decides when to pass it).
 */

/**
 * Concurrent discovery searches. Matches the existence check's own concurrency —
 * both hit the same provider, so there's no reason for discovery to be the more
 * timid of the two.
 *
 * This paces the searches but does not bound them: nothing caps how many items
 * may omit an MPN, so a 500-item request of pure descriptions is 500 searches.
 */
const DISCOVERY_CONCURRENCY = 8;

export const createMpnService = (deps: {
  repo?: MpnRepository;
  web: TavilyVerifier;
  discovery: MpnDiscoveryService;
}) => {
  const { repo, web, discovery } = deps;

  /** Mine candidates for every item that arrived without an MPN. */
  const runDiscovery = async (
    items: MpnLookupItem[],
  ): Promise<Map<number, RankedCandidate[]>> => {
    const pending = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !item.mpn);
    if (pending.length === 0) return new Map();

    const results = await mapWithConcurrency(
      pending,
      DISCOVERY_CONCURRENCY,
      async ({ item, index }) => {
        try {
          return [index, await discovery.discover(item.description)] as const;
        } catch (err) {
          // One bad description must not fail the batch; it yields no candidates.
          logger.warn({ err, index }, 'mpn discovery failed for item');
          return [index, [] as RankedCandidate[]] as const;
        }
      },
    );
    return new Map(results);
  };

  const lookup = async (items: MpnLookupItem[]): Promise<MpnLookupResponse> => {
    // Query one row per distinct MPN; the DTO fans results back to every item.
    const lowered = [
      ...new Set(items.filter((i) => i.mpn).map((i) => normalizeMpn(i.mpn))),
    ];

    // Tier 1 — catalog. A query failure degrades to the web fallback for all
    // MPNs rather than failing the request (the catalog is a cache, not the law).
    let rows: ComponentRow[] = [];
    if (repo && lowered.length > 0) {
      try {
        rows = await repo.findByLowerMpns(lowered);
      } catch (err) {
        logger.warn({ err }, 'catalog lookup failed; using web fallback for all MPNs');
      }
    }

    // Tier 2 — web-confirm the catalog misses (existence only). Runs alongside
    // discovery: the two paths touch different items and share no state.
    const found = new Set(rows.map((r) => r.key));
    const misses = lowered.filter((key) => !found.has(key));
    const [webConfirmed, candidatesByIndex] = await Promise.all([
      misses.length > 0 ? web.verify(misses) : Promise.resolve(new Set<string>()),
      runDiscovery(items),
    ]);

    return toLookupResponse(items, rows, webConfirmed, candidatesByIndex);
  };

  return { lookup };
};

export type MpnService = ReturnType<typeof createMpnService>;
