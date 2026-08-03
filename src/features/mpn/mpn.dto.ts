import { normalizeMpn } from '../../shared/helpers/helpers.js';
import type { RankedCandidate } from './mpn.discovery.rank.js';
import type { ComponentRow } from './mpn.repository.js';
import type { MpnLookupItem } from './mpn.schema.js';
import type { MpnCandidate, MpnLookupResponse, MpnLookupResult } from './mpn.types.js';

/**
 * Build the lookup response. Pure, no I/O. Results are positional — one per
 * request item, same order — so a description-only item has somewhere to live
 * and duplicates no longer collapse the way a keyed map made them.
 *
 * Resolution order per item:
 *   - no mpn                            -> discovery candidates (match false)
 *   - a catalog row (by lowercased mpn) -> match, source 'catalog' + make/description
 *   - else in `webConfirmed`            -> match, source 'web' (existence only)
 *   - else                              -> miss (match false, source null)
 */

/** Evidence explains a candidate; it isn't a dump of every hit. */
const MAX_EVIDENCE = 5;

const toCandidate = (candidate: RankedCandidate): MpnCandidate => ({
  mpn: candidate.mpn.toUpperCase(),
  score: candidate.score,
  confidence: candidate.confidence,
  evidence: candidate.evidence.slice(0, MAX_EVIDENCE).map((e) => ({
    url: e.url,
    host: e.host,
    domainClass: e.domainClass,
    origin: e.origin,
    inTitle: e.inTitle,
  })),
});

/** An item that carried no MPN: the answer is the mined candidate list. */
const toDiscoveryResult = (candidates: RankedCandidate[]): MpnLookupResult => ({
  mpn: null,
  match: false,
  source: null,
  make: null,
  description: null,
  candidates: candidates.map(toCandidate),
});

const toMpnResult = (
  mpn: string,
  row: ComponentRow | undefined,
  webConfirmed: boolean,
): MpnLookupResult => {
  const base = { mpn: mpn.trim().toUpperCase(), candidates: [] };
  if (row) {
    return {
      ...base,
      match: true,
      source: 'catalog',
      make: row.manufacturer ?? null,
      description: row.description ?? null,
    };
  }
  if (webConfirmed) {
    // Web search only confirms the part is real — no manufacturer/description.
    return { ...base, match: true, source: 'web', make: null, description: null };
  }
  return { ...base, match: false, source: null, make: null, description: null };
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
      if (!item.mpn) return toDiscoveryResult(candidatesByIndex.get(index) ?? []);
      const key = normalizeMpn(item.mpn); // shared normalize — the catalog/web join key
      return toMpnResult(item.mpn, byKey.get(key), webConfirmed.has(key));
    }),
  };
};
