import { z } from '../../shared/zod.js';

/**
 * Request for a batch MPN lookup. The client sends up to 500 MPNs; matching is
 * case-insensitive (we lowercase before querying), so casing here doesn't matter.
 */
export const mpnLookupSchema = z.object({
  mpns: z.array(z.string().trim().min(1).max(100)).min(1).max(500),
});

export type MpnLookupInput = z.infer<typeof mpnLookupSchema>;

/** Per-MPN result: whether it was found, where, and (if in the catalog) its
 *  make + description. `source` is 'catalog' (authoritative, has metadata),
 *  'web' (existence confirmed via web search — no metadata), or null on a miss. */
export const mpnMatchSchema = z
  .object({
    match: z.boolean(),
    source: z.enum(['catalog', 'web']).nullable(),
    make: z.string().nullish(),
    description: z.string().nullish(),
  })
  .openapi('MpnMatch');

/**
 * The lookup response: a map keyed by the uppercased MPN. Every requested MPN is
 * present; misses have `match: false`, `source: null`, and null make/description.
 */
export const mpnLookupResponseSchema = z
  .record(z.string(), mpnMatchSchema)
  .openapi('MpnLookupResponse');
