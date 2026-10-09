import { normalizeMpn } from '../../shared/helpers/helpers.js';
import type { RankedCandidate } from './mpn.discovery.rank.js';
import type { ComponentRow } from './mpn.repository.js';
import type { MpnLookupItem } from './mpn.schema.js';
import type { MpnLookupResponse, MpnLookupResult } from './mpn.types.js';

/**
 * Build the lookup response. Pure, no I/O. Results are positional — one per
 * request item, same order — so a description-only item has somewhere to live
 * and duplicates no longer collapse the way a keyed map made them.
 *
 * Resolution order per item:
 *   - no mpn                            -> discovery candidates (match false)
 *   - a catalog row (by lowercased mpn) -> match, source 'catalog' + make/description
 *   - else in `webConfirmed`            -> match, source 'web' (existence only)
 *   - else                              -> miss (match false, source null), with
 *                                          `candidates` holding whatever Tier 3
 *                                          mined from the MPN text itself — leads,
 *                                          not a match.
 */

/**
 * The description to report: the catalog's when we have one (authoritative), and
 * otherwise the caller's own text echoed back. A web hit and a miss both carry no
 * catalog metadata, so without this the caller loses the description it supplied.
 */
const describe = (item: MpnLookupItem, row?: ComponentRow): string | null =>
  row?.description ?? (item.description || null);

/**
 * An item that carried no MPN: the answer is the mined part numbers, best first.
 * The corroboration score decides the ORDER only — it isn't returned, so a
 * caller sees a plain ranked list of leads rather than a ranking to reason about.
 */
const toDiscoveryResult = (
  item: MpnLookupItem,
  candidates: RankedCandidate[],
): MpnLookupResult => ({
  mpn: null,
  match: false,
  source: null,
  make: null,
  description: describe(item),
  candidates: candidates.map((c) => c.mpn.toUpperCase()),
});

const toMpnResult = (
  item: MpnLookupItem,
  row: ComponentRow | undefined,
  webConfirmed: boolean,
  missCandidates: RankedCandidate[],
): MpnLookupResult => {
  const base = {
    mpn: item.mpn.trim().toUpperCase(),
    description: describe(item, row),
  };
  if (row) {
    return {
      ...base,
      match: true,
      source: 'catalog',
      make: row.manufacturer ?? null,
      candidates: [],
    };
  }
  // Web search only confirms the part is real — it yields no manufacturer.
  if (webConfirmed)
    return { ...base, match: true, source: 'web', make: null, candidates: [] };
  // Neither tier confirmed it — Tier 3's mined leads, if any, ride along on the miss.
  return {
    ...base,
    match: false,
    source: null,
    make: null,
    candidates: missCandidates.map((c) => c.mpn.toUpperCase()),
  };
};

export const toLookupResponse = (
  items: MpnLookupItem[],
  rows: ComponentRow[],
  webConfirmed: Set<string> = new Set(),
  candidatesByIndex: Map<number, RankedCandidate[]> = new Map(),
): MpnLookupResponse => {
  // First row wins if two catalog rows collapse to the same lower key.
  const byKey = new Map<string, ComponentRow>();
  for (const row of rows) {
    if (!byKey.has(row.key)) byKey.set(row.key, row);
  }

  return {
    results: items.map((item, index) => {
      if (!item.mpn) return toDiscoveryResult(item, candidatesByIndex.get(index) ?? []);
      const key = normalizeMpn(item.mpn); // shared normalize — the catalog/web join key
      return toMpnResult(
        item,
        byKey.get(key),
        webConfirmed.has(key),
        candidatesByIndex.get(index) ?? [],
      );
    }),
  };
};
