import { normalizeMpn } from '../../shared/helpers/helpers.js';
import type { ComponentRow } from './mpn.repository.js';
import type { MpnLookupResponse } from './mpn.types.js';

/**
 * Build the lookup response. Pure, no I/O. Keys are the requested MPN uppercased;
 * every requested MPN appears. Resolution order per MPN:
 *   - a catalog row (matched by lowercased MPN)  -> match, source 'catalog' + make/description
 *   - else in `webConfirmed` (lowercased)        -> match, source 'web' (existence only)
 *   - else                                       -> miss (match false, source null)
 */
export const toLookupResponse = (
  requestedMpns: string[],
  rows: ComponentRow[],
  webConfirmed: Set<string> = new Set(),
): MpnLookupResponse => {
  // First row wins if two differently-cased MPNs collapse to the same lower key.
  const byKey = new Map<string, ComponentRow>();
  for (const row of rows) {
    if (!byKey.has(row.key)) byKey.set(row.key, row);
  }

  const out: MpnLookupResponse = {};
  for (const mpn of requestedMpns) {
    const key = normalizeMpn(mpn); // shared normalize — the catalog/web join key
    const displayKey = mpn.trim().toUpperCase(); // response is keyed by the uppercased MPN
    const hit = byKey.get(key);
    if (hit) {
      out[displayKey] = {
        match: true,
        source: 'catalog',
        make: hit.manufacturer ?? null,
        description: hit.description ?? null,
      };
    } else if (webConfirmed.has(key)) {
      // Web search only confirms the part is real — no manufacturer/description.
      out[displayKey] = {
        match: true,
        source: 'web',
        make: null,
        description: null,
      };
    } else {
      out[displayKey] = {
        match: false,
        source: null,
        make: null,
        description: null,
      };
    }
  }
  return out;
};
