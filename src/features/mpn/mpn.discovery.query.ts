import { TRUSTED_SEARCH_DOMAINS } from './mpn.tavily.helpers.js';

/**
 * Pure query construction for description -> MPN discovery. Turns a free-text
 * component description (typically a BOM line) into the single web query we
 * actually send — the plain, cleaned description scoped to trusted sources.
 * That's the highest-precision option: appending words like "part number" or
 * "datasheet" risks pulling results toward generic/aggregator pages rather than
 * the specific product, and an open-web variant drops the trusted-domain
 * filter entirely. One query also keeps the endpoint to one Tavily call per
 * discovery run instead of three.
 *
 * Two jobs, both of which have to happen before the network:
 *   1. strip BOM noise (ref-des prefixes, quantities, "datasheet"/"pdf" filler)
 *      that hurts ranking without adding signal, and
 *   2. neutralize anything that could act as a search operator or break the
 *      query string — the description is user input, unlike the MPN path where
 *      `isSearchableMpn` gates the value.
 *
 * No I/O — unit-testable in isolation.
 */

export interface DiscoveryQuery {
  text: string;
  /** Restrict to `TRUSTED_SEARCH_DOMAINS`; false means an open-web search. */
  scoped: boolean;
}

export interface BuiltQueries {
  /** The cleaned description actually searched (echoed back for debugging). */
  normalized: string;
  queries: DiscoveryQuery[];
}

/** Domains the scoped queries are restricted to (re-exported for the client call). */
export { TRUSTED_SEARCH_DOMAINS };

// Zero-width and bidi-control characters, written as escapes so the source stays
// reviewable (see the house gotcha about literal invisible characters).
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\uFEFF]/g;
/**
 * Whitelist of what may reach the search provider: letters, digits, whitespace,
 * and the punctuation that genuinely carries meaning in a component description
 * ("0.1uF", "1/4W", "±5%", "3.3V"). Everything else — quotes, brackets, boolean
 * operators, semicolons — is dropped, so a description can never restructure the
 * query. A whitelist rather than a blocklist because the input is user text and
 * the set of operators varies by provider.
 */
const DISALLOWED_CHARS = /[^\p{L}\p{N}\s.,/+#%&_±-]/gu;
/** A leading dash is an exclusion operator on most engines — strip it per token. */
const LEADING_DASH = /(^|\s)-+/g;
// Leading BOM cruft: "10x", "5 pcs", "C12, C13 -", "R1/R2:".
const QUANTITY_PREFIX = /^\s*\d+\s*(x|pcs?|nos?|ea|each)\b/i;
const REFDES_PREFIX = /^\s*(?:[A-Z]{1,3}\d+[\s,/]*){1,12}[-:]\s*/;
// Filler that pulls results toward datasheet aggregators instead of product pages.
const FILLER_WORDS = /\b(datasheet|data\s*sheet|pdf|rohs|qty|quantity|part\s*no\.?)\b/gi;

const MAX_QUERY_LEN = 180;
/** Punctuation alone isn't a description — require this many alphanumerics. */
const MIN_ALNUM = 3;

/** Clean a raw description down to the text we are willing to search for. */
const clean = (raw: string): string =>
  raw
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .replace(REFDES_PREFIX, '')
    .replace(QUANTITY_PREFIX, '')
    .replace(DISALLOWED_CHARS, ' ')
    .replace(FILLER_WORDS, ' ')
    .replace(LEADING_DASH, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_QUERY_LEN)
    .trim();

/**
 * The cleaned description, or empty when nothing worth searching survived. The
 * alphanumeric floor matters: cleaning can reduce an input that passed the
 * schema's length check ("......") to pure punctuation, and searching for that
 * burns an API call to return nothing.
 */
const normalizeDescription = (raw: string): string => {
  const text = clean(raw);
  return (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= MIN_ALNUM ? text : '';
};

/**
 * Build the query for one description: the cleaned description, scoped to
 * `TRUSTED_SEARCH_DOMAINS`. `queries` stays an array (rather than a single
 * value) so the service's fan-out over queries keeps working unchanged if a
 * second angle is ever reintroduced.
 *
 * `normalized` is empty when nothing searchable survived cleaning — the caller
 * treats that as a bad request rather than sending a blank query.
 */
export const buildDiscoveryQueries = (description: string): BuiltQueries => {
  const normalized = normalizeDescription(description);
  if (!normalized) return { normalized, queries: [] };

  return { normalized, queries: [{ text: normalized, scoped: true }] };
};
