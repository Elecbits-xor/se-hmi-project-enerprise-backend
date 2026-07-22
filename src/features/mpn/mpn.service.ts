import { logger } from '../../config/logger.js';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import { toLookupResponse } from './mpn.dto.js';
import type { ComponentRow, MpnRepository } from './mpn.repository.js';
import type { TavilyVerifier } from './mpn.tavily.js';
import type { MpnLookupResponse } from './mpn.types.js';

/**
 * MPN lookup business logic. Factory function + DI. Two-tier:
 *
 *   1. the components catalog (authoritative; the only source of make/description),
 *   2. for the catalog's misses, a Tavily web search that confirms EXISTENCE ONLY
 *      (no metadata) on a trusted distributor/manufacturer/Octopart domain.
 *
 * `repo` is optional so the lookup still works web-only when the catalog is
 * disabled/unreachable (the controller decides when to pass it).
 */
export const createMpnService = (deps: { repo?: MpnRepository; web: TavilyVerifier }) => {
  const { repo, web } = deps;

  const lookup = async (mpns: string[]): Promise<MpnLookupResponse> => {
    // Query one row per distinct MPN; the DTO fans results back to every input.
    const lowered = [...new Set(mpns.map(normalizeMpn))];

    // Tier 1 — catalog. A query failure degrades to the web fallback for all
    // MPNs rather than failing the request (the catalog is a cache, not the law).
    let rows: ComponentRow[] = [];
    if (repo) {
      try {
        rows = await repo.findByLowerMpns(lowered);
      } catch (err) {
        logger.warn({ err }, 'catalog lookup failed; using web fallback for all MPNs');
      }
    }

    // Tier 2 — web-confirm the catalog misses (existence only).
    const found = new Set(rows.map((r) => r.key));
    const misses = lowered.filter((key) => !found.has(key));
    const webConfirmed = misses.length > 0 ? await web.verify(misses) : new Set<string>();

    return toLookupResponse(mpns, rows, webConfirmed);
  };

  return { lookup };
};

export type MpnService = ReturnType<typeof createMpnService>;
