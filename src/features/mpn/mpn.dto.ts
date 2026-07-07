import type { ComponentRow } from './mpn.repository.js';
import type { MpnLookupResponse } from './mpn.types.js';

/**
 * Build the lookup response. Pure, no I/O. Keys are the requested MPN uppercased;
 * every requested MPN appears, matched to a catalog row by its lowercased form.
 * Misses (and null make/description) collapse to empty strings.
 */
export const toLookupResponse = (
  requestedMpns: string[],
  rows: ComponentRow[],
): MpnLookupResponse => {
  // First row wins if two differently-cased MPNs collapse to the same lower key.
  const byKey = new Map<string, ComponentRow>();
  for (const row of rows) {
    if (!byKey.has(row.key)) byKey.set(row.key, row);
  }

  const out: MpnLookupResponse = {};
  for (const mpn of requestedMpns) {
    const trimmedMpn = mpn.trim();
    const hit = byKey.get(trimmedMpn.toLowerCase());
    out[trimmedMpn.toUpperCase()] = hit
      ? {
          match: true,
          make: hit.manufacturer ?? null,
          description: hit.description ?? null,
        }
      : { match: false, make: null, description: null };
  }
  return out;
};
