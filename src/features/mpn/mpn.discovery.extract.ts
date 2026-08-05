import { normalizeMpn } from '../../shared/helpers/helpers.js';
import type { TavilySearchResult } from '../../shared/tavily.js';
import {
  classifyDomain,
  containsExactToken,
  isSearchableMpn,
} from './mpn.tavily.helpers.js';
import type { DomainClass } from './mpn.tavily.helpers.js';

/**
 * Pure candidate mining: search results -> plausible MPNs.
 *
 * This is the step that has no equivalent in the forward lookup. There the MPN is
 * known and matching is a proof (`containsExactToken`); here we have to GUESS the
 * part number out of retrieved text. Nothing downstream verifies the guess, so the
 * filters below are the only thing standing between a noisy page and the response
 * — hence the bias to precision over recall throughout.
 *
 * Two strategies, deliberately ranked:
 *   - URL mining: distributor product URLs carry the MPN as a path segment, so a
 *     per-domain pattern yields near-noise-free candidates. Preferred.
 *   - Text mining: MPN-shaped tokens in the title/snippet. Needed for pages whose
 *     URL is a slug or an id, but noisy — hence the unit/package/stopword filters.
 *
 * No I/O — unit-testable in isolation.
 */

export type CandidateOrigin = 'url' | 'text';

export interface CandidateEvidence {
  url: string;
  host: string;
  domainClass: DomainClass;
  origin: CandidateOrigin;
  /** Whether the result's TITLE carries the candidate — a stronger signal than a snippet. */
  inTitle: boolean;
}

export interface ExtractedCandidate {
  /** Normalized (trimmed + lowercased) MPN, via the shared `normalizeMpn`. */
  mpn: string;
  evidence: CandidateEvidence[];
}

// --- URL mining -------------------------------------------------------------

/**
 * Per-domain product-URL patterns whose capture group is the MPN. Only domains
 * where the MPN is a whole, unambiguous path segment are listed — LCSC and
 * Octopart bury it inside a slug with the manufacturer, so they are left to text
 * mining rather than extracted wrongly with confidence.
 */
const URL_RULES: readonly { domain: string; pattern: RegExp }[] = [
  // digikey.com/en/products/detail/<mfr>/<MPN>/<id>
  { domain: 'digikey.com', pattern: /\/products\/detail\/[^/]+\/([^/]+)\/\d+/i },
  { domain: 'digikey.in', pattern: /\/products\/detail\/[^/]+\/([^/]+)\/\d+/i },
  // mouser.com/ProductDetail/<mfr>/<MPN>
  { domain: 'mouser.com', pattern: /\/ProductDetail\/[^/]+\/([^/?#]+)/i },
  { domain: 'mouser.in', pattern: /\/ProductDetail\/[^/]+\/([^/?#]+)/i },
  // arrow.com/en/products/<MPN>/<mfr>
  { domain: 'arrow.com', pattern: /\/products\/([^/]+)\/[^/]+/i },
  // element14 / farnell / newark: /<mfr>/<MPN>/<slug>/dp/<sku>
  { domain: 'element14.com', pattern: /^\/[^/]+\/([^/]+)\/[^/]+\/dp\/\d+/i },
  { domain: 'farnell.com', pattern: /^\/[^/]+\/([^/]+)\/[^/]+\/dp\/\d+/i },
  { domain: 'newark.com', pattern: /^\/[^/]+\/([^/]+)\/[^/]+\/dp\/\d+/i },
  // rs-online / rsdelivers: /product/<mfr>/<MPN>/<sku>
  { domain: 'rs-online.com', pattern: /\/product\/[^/]+\/([^/]+)\// },
  { domain: 'rsdelivers.com', pattern: /\/product\/[^/]+\/([^/]+)\// },
  // ti.com/product/<MPN>
  { domain: 'ti.com', pattern: /\/product\/([^/?#]+)/i },
];

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

const pathOf = (url: string): string => {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return '';
  }
};

const matchesSuffix = (host: string, domain: string): boolean =>
  host === domain || host.endsWith('.' + domain);

/** The MPN embedded in a known distributor product URL, or null. */
const mpnFromUrl = (host: string, url: string): string | null => {
  const rule = URL_RULES.find((r) => matchesSuffix(host, r.domain));
  if (!rule) return null;
  return rule.pattern.exec(pathOf(url))?.[1] ?? null;
};

// --- Text mining ------------------------------------------------------------

const TOKEN_SPLIT = /[^a-zA-Z0-9\-_./+#,]+/;
const TRIM_PUNCT = /^[-_./+#,]+|[-_./+#,]+$/g;
const MIN_TEXT_LEN = 4;
const MAX_TEXT_LEN = 32;

/** A bare value + unit ("10uf", "50v", "0.25w") — a parameter, never a part number. */
const UNIT_VALUE =
  /^\d+(\.\d+)?(uf|nf|pf|mf|f|ohms?|r|k|m|v|kv|mv|mah|ah|a|ma|ua|w|mw|hz|khz|mhz|ghz|mm|cm|in|mil|ppm|awg|bit|pin|p)$/;
/**
 * A package/footprint code ("sot23", "to-220", "qfn48", "sot-23-6", "tsop-6") —
 * describes the part, isn't the part. The optional second number is the pin
 * count distributors append; without it "sot-23-6" reads as MPN-shaped and lands
 * in the response, which is exactly what used to happen.
 */
const PACKAGE_CODE =
  /^(sot|soic|sop|ssop|tssop|tsop|msop|vssop|qfn|dfn|udfn|wson|lqfp|tqfp|qfp|bga|csp|to|smd|smt|dip|pdip|sod|dpak|d2pak|sma|smb|smc)-?\d{1,4}[a-z]?([-/]\d{1,2})?$/;
/**
 * Package names that would be unsafe to derive from a prefix rule. "SC59"/"SC70"
 * are packages, but Semtech ships real parts as "SC1234" — a `^sc\d+` rule would
 * silently eat them, so the package spellings are listed one by one instead.
 */
const STOPWORDS = new Set([
  'iso9001',
  'rev1',
  'rev2',
  'rev3',
  'en-us',
  'utf-8',
  'h1',
  'x1',
  'sc59',
  'sc70',
  'sc74',
  'sc88',
]);
const PACK_QUANTITY = /^\d+(pcs|pack|lot|pk)$/;
/**
 * A URL that survived tokenizing — '.' and '/' are legal in MPNs, so a bare
 * "www.infineon.com/optimos6" in a snippet is otherwise indistinguishable from a
 * part number by shape alone.
 */
const URL_LIKE = /^https?|^www\.|\.(com|net|org|cn|jp|de|co|io|in|eu)([/.]|$)/;

/**
 * Whether a token is shaped like a part number. Requires both a letter and a
 * digit, which alone removes most prose and most bare values; the rest is the
 * filter list above. Deliberately strict — a missed candidate costs one lead, a
 * bad one reaches the caller as a part number to go chase.
 */
const isMpnShaped = (token: string): boolean =>
  token.length >= MIN_TEXT_LEN &&
  token.length <= MAX_TEXT_LEN &&
  /[a-z]/.test(token) &&
  /[0-9]/.test(token) &&
  !UNIT_VALUE.test(token) &&
  !PACKAGE_CODE.test(token) &&
  !PACK_QUANTITY.test(token) &&
  !URL_LIKE.test(token) &&
  !STOPWORDS.has(token);

/** MPN-shaped tokens in a piece of result text, already normalized. */
const mpnLikeTokens = (text: string): string[] => {
  const out: string[] = [];
  for (const raw of text.normalize('NFKC').split(TOKEN_SPLIT)) {
    const token = normalizeMpn(raw).replace(TRIM_PUNCT, '');
    if (isMpnShaped(token)) out.push(token);
  }
  return out;
};

// --- Assembly ---------------------------------------------------------------

/** Marketplaces relist anything under any name — their pages are pure noise here. */
const EXCLUDED_CLASSES = new Set<DomainClass>(['marketplace']);

/**
 * Mine candidate MPNs from a set of search results, merging the evidence for each
 * distinct candidate. Evidence is deduplicated per (candidate, url, origin), so a
 * part repeated across a page's title and snippet counts once for that page but
 * still gains from appearing on a second, independent source.
 */
export const extractCandidates = (
  results: TavilySearchResult[],
): ExtractedCandidate[] => {
  const byMpn = new Map<string, Map<string, CandidateEvidence>>();

  const add = (
    mpnRaw: string,
    origin: CandidateOrigin,
    result: TavilySearchResult,
    host: string,
    domainClass: DomainClass,
  ): void => {
    const mpn = normalizeMpn(mpnRaw).replace(TRIM_PUNCT, '');
    // The same gate the forward lookup uses before it will search for an MPN.
    if (!isSearchableMpn(mpn)) return;

    const evidence = byMpn.get(mpn) ?? new Map<string, CandidateEvidence>();
    byMpn.set(mpn, evidence);
    const dedupeKey = `${origin}:${result.url}`;
    if (evidence.has(dedupeKey)) return;
    evidence.set(dedupeKey, {
      url: result.url,
      host,
      domainClass,
      origin,
      inTitle: containsExactToken(result.title, mpn),
    });
  };

  for (const result of results) {
    const host = hostOf(result.url);
    if (!host) continue;
    const domainClass = classifyDomain(result.url);
    if (EXCLUDED_CLASSES.has(domainClass)) continue;

    const fromUrl = mpnFromUrl(host, result.url);
    if (fromUrl) add(fromUrl, 'url', result, host, domainClass);

    for (const token of mpnLikeTokens(`${result.title} ${result.snippet}`)) {
      add(token, 'text', result, host, domainClass);
    }
  }

  return [...byMpn].map(([mpn, evidence]) => ({ mpn, evidence: [...evidence.values()] }));
};
