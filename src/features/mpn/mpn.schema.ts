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
    description: z.string().trim().max(300).optional().default(''),
  })
  .refine((item) => item.mpn.length > 0 || item.description.length > 0, {
    message: 'each item needs an mpn or a description',
  });

/**
 * Request for a batch lookup. Up to 500 items; matching is case-insensitive (we
 * lowercase before querying), so casing doesn't matter.
 *
 * Description-only items are capped far lower because each one costs a web
 * search: the cap is a hard 400 rather than a silent truncation, so a caller
 * never believes rows were processed when they were dropped.
 */
export const mpnLookupSchema = z
  .object({
    items: z.array(mpnLookupItemSchema).min(1).max(500),
  })
  .refine((body) => body.items.filter((i) => !i.mpn).length <= 25, {
    path: ['items'],
    message: 'at most 25 items may omit an mpn (each costs a web search)',
  });

export type MpnLookupItem = z.infer<typeof mpnLookupItemSchema>;
export type MpnLookupInput = z.infer<typeof mpnLookupSchema>;

/** Where a candidate was seen, and how strongly. `origin` 'url' means the MPN was
 *  a path segment of a product URL (high precision); 'text' means a token in the
 *  page title or snippet (noisier). */
export const mpnCandidateEvidenceSchema = z
  .object({
    url: z.string(),
    host: z.string(),
    // Mirrors the shared DomainClass union. 'marketplace' is in the union but
    // never reaches a response — those results are dropped before extraction.
    domainClass: z.enum([
      'manufacturer',
      'distributor',
      'reference',
      'marketplace',
      'unknown',
    ]),
    origin: z.enum(['url', 'text']),
    inTitle: z.boolean(),
  })
  .openapi('MpnCandidateEvidence');

/** A candidate MPN mined from web search for a description-only item. There is no
 *  verification step, so `score`/`confidence` describe how corroborated the
 *  candidate is across the search results gathered (distinct trusted hosts, URL
 *  vs. prose, title hits) — not proof the part exists. Treat each as a lead. */
export const mpnCandidateSchema = z
  .object({
    mpn: z.string(),
    score: z.number(),
    confidence: z.enum(['high', 'medium', 'low']),
    evidence: z.array(mpnCandidateEvidenceSchema),
  })
  .openapi('MpnCandidate');

/**
 * One result, positionally matching the request item at the same index.
 *
 * `mpn` is the requested part number uppercased, or null for a description-only
 * item. `description` is the CATALOG description (only ever set on a catalog
 * hit) — not an echo of the request's description. `candidates` is non-empty
 * only for description-only items.
 */
export const mpnLookupResultSchema = z
  .object({
    mpn: z.string().nullable(),
    match: z.boolean(),
    source: z.enum(['catalog', 'web']).nullable(),
    make: z.string().nullable(),
    description: z.string().nullable(),
    candidates: z.array(mpnCandidateSchema),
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
