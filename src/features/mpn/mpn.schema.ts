import { z } from '../../shared/zod.js';

/**
 * A single lookup item. Either identifier may be supplied:
 *
 *   - `mpn` present  -> normal two-tier existence check (catalog, then web).
 *   - `mpn` empty    -> `description` is mined for candidate MPNs instead.
 *
 * Empty strings are accepted (unlike the previous `mpns: string[]` contract,
 * where a blank rejected the whole batch) precisely because a blank MPN is the
 * signal to run discovery — a BOM row with no part number is the case this
 * endpoint now handles rather than refuses.
 */
export const mpnLookupItemSchema = z
  .object({
    mpn: z.string().trim().max(100).optional().default(''),
    description: z.string().trim().optional().default(''),
  })
  .refine((item) => item.mpn.length > 0 || item.description.length > 0, {
    message: 'each item needs an mpn or a description',
  });

/**
 * Request for a batch lookup. Up to 500 items; matching is case-insensitive (we
 * lowercase before querying), so casing doesn't matter.
 *
 * Description-only items are NOT capped separately, so a request may ask for up
 * to 500 web searches. `DISCOVERY_CONCURRENCY` in the service paces them, but
 * nothing bounds the total — see the note there.
 */
export const mpnLookupSchema = z.object({
  items: z.array(mpnLookupItemSchema).min(1).max(500),
});

export type MpnLookupItem = z.infer<typeof mpnLookupItemSchema>;
export type MpnLookupInput = z.infer<typeof mpnLookupSchema>;

/**
 * One result, positionally matching the request item at the same index.
 *
 * `mpn` is the requested part number uppercased, or null for a description-only
 * item. `description` is the CATALOG description (only ever set on a catalog
 * hit) — not an echo of the request's description.
 *
 * `candidates` is part numbers, best first, each in a spelling a trusted
 * manufacturer/distributor product page printed in its title: for a
 * description-only item, found by searching the description; for an mpn item
 * that neither tier could confirm, found in the pages the existence check
 * (Tier 2) already fetched, and only when it is a plausible correction of the
 * queried mpn. Empty for a catalog or web match, and empty when nothing
 * qualifies. They are leads, not matches: ranking uses the corroboration score
 * (see mpn.discovery.rank.ts) but only the ordering survives into the response.
 */
export const mpnLookupResultSchema = z
  .object({
    mpn: z.string().nullable(),
    match: z.boolean(),
    source: z.enum(['catalog', 'web']).nullable(),
    make: z.string().nullable(),
    description: z.string().nullable(),
    candidates: z.array(z.string()),
  })
  .openapi('MpnLookupResult');

/**
 * The lookup response: results in request order, one per item. Positional rather
 * than keyed by MPN so description-only items have somewhere to live, and so two
 * differently-cased duplicates no longer collapse into a single entry.
 */
export const mpnLookupResponseSchema = z
  .object({
    results: z.array(mpnLookupResultSchema),
  })
  .openapi('MpnLookupResponse');
