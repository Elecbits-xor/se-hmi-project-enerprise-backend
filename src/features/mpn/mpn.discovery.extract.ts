import { normalizeMpn } from '../../shared/helpers/helpers.js';
import type { TavilySearchResult } from '../../shared/tavily.js';
import {
  classifyDomain,
  isSearchableMpn,
  isTrustedPartPage,
} from './mpn.tavily.helpers.js';
import type { DomainClass } from './mpn.tavily.helpers.js';

/**
 * Pure candidate mining: search results -> part numbers that a trusted source has
 * actually printed.
 *
 * This is the step that has no equivalent in the forward lookup. There the MPN is
 * known and matching is a proof (`containsExactToken`); here we have to find part
 * numbers in retrieved pages. Nothing downstream re-verifies them, so a candidate
 * is only accepted in a spelling a trusted source printed verbatim:
 *
 *   - TITLE tokens of trusted single-part pages (`isTrustedPartPage` — the same
 *     standard the existence check uses) are the only thing that creates a
 *     candidate. Distributors and manufacturers title a product page with the
 *     part number in its official spelling.
 *   - URL slugs only CORROBORATE a title spelling. Sites rewrite punctuation in
 *     URLs ("MCP2515-I/SO" becomes ".../MCP2515-I-SO"), so a slug's spelling is
 *     never returned on its own.
 *   - Snippet text is never mined. It is where code identifiers, register names,
 *     prices, filenames and distributor stock codes come from.
 *
 * Titles still carry spec fragments ("128M-bit", "150-kHz", "Cortex-M3"), so the
 * shape filters below remain.
 *
 * No I/O — unit-testable in isolation.
 */

export type CandidateOrigin = 'title' | 'url';

export interface CandidateEvidence {
  url: string;
  host: string;
  domainClass: DomainClass;
  origin: CandidateOrigin;
}

export interface ExtractedCandidate {
  /** Normalized (trimmed + lowercased) MPN, in the spelling a trusted title printed. */
  mpn: string;
  evidence: CandidateEvidence[];
}

/**
 * Letters and digits only. Two spellings with the same key are the same part
 * written with different punctuation ("mcp2515-i/so", "mcp2515-i-so").
 */
export const alnumKey = (mpn: string): string => mpn.replace(/[^a-z0-9]/g, '');

// --- URL slugs (corroboration only) -----------------------------------------

/**
 * Per-domain product-URL patterns whose capture group is the MPN slug. Only
 * domains where the slug is a whole, unambiguous path segment are listed.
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

/** The MPN slug embedded in a known distributor product URL, or null. */
const mpnFromUrl = (host: string, url: string): string | null => {
  const rule = URL_RULES.find((r) => matchesSuffix(host, r.domain));
  if (!rule) return null;
  return rule.pattern.exec(pathOf(url))?.[1] ?? null;
};

// --- Title tokens -----------------------------------------------------------

const TOKEN_SPLIT = /[^a-zA-Z0-9\-_./+#,]+/;
const TRIM_PUNCT = /^[-_./+#,]+|[-_./+#,]+$/g;
const MIN_TEXT_LEN = 4;
const MAX_TEXT_LEN = 32;

/**
 * A quantity: a number (optionally a decimal, fraction or range) followed by a
 * single word — "8-bit", "128m-bit", "150-khz", "28-pin", "860sps", "1/16w",
 * "0.1-1.0mhz", "400mb/s". Real part numbers switch between letters and digits
 * more than once ("2n2222a", "74hc595n"), so "number then one word" is a spec,
 * not a part. Known casualty: a short base part like Bourns "3296w".
 */
const SPEC_QUANTITY = /^\d+([.,/]\d+)?(-\d+([.,]\d+)?)?[-/]?[a-z]+([-/][a-z]+)?$/;
/**
 * A package/footprint code ("sot23", "to-220ab", "qfn48", "sot-23-6",
 * "sot-223-3l", "sod-123fl") — describes the part, isn't the part. The optional
 * second number is the pin count distributors append.
 */
const PACKAGE_CODE =
  /^(sot|soic|sop|ssop|tssop|tsop|msop|vssop|qfn|dfn|udfn|wson|lqfp|tqfp|qfp|bga|csp|to|smd|smt|dip|pdip|sod|dpak|d2pak|sma|smb|smc)-?\d{1,4}[a-z]{0,2}([-/]\d{1,2}[a-z]?)?$/;
/**
 * Crystal package names ("hc-49", "hc-49/us"). Spelled out rather than added as
 * an "hc" package prefix, which would also eat the HC-05/HC-06 modules.
 */
const CRYSTAL_PACKAGE = /^hc-?49(\/?(u|s|us|smd))?$/;
/**
 * Several parts written as one heading ("esp32-wroom-32e/32ue",
 * "mcp2561/2562"): a slash followed by a digit starts another part's suffix.
 * Real slash MPNs put a letter code after it ("mcp2515-i/so", "lm2596s-adj/nopb").
 */
const VARIANT_LIST = /\/\d[a-z0-9]*$/;
/**
 * Package names that would be unsafe to derive from a prefix rule. "SC59"/"SC70"
 * are packages, but Semtech ships real parts as "SC1234" — a `^sc\d+` rule would
 * silently eat them, so the package spellings are listed one by one instead.
 */
const STOPWORDS = new Set([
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
  'element14',
]);
/**
 * A URL that survived tokenizing — '.' and '/' are legal in MPNs, so a bare
 * "www.infineon.com/optimos6" is otherwise indistinguishable from a part number
 * by shape alone.
 */
const URL_LIKE = /^https?|^www\.|\.(com|net|org|cn|jp|de|co|io|in|eu)([/.]|$)/;
/**
 * Management/automotive standard numbers ("iso9001", "iso/ts-16949"). Listed
 * one by one: TI ships real parts as "iso7721" and "iso1050", which a general
 * `^iso\d+` rule would eat.
 */
const ISO_STANDARD =
  /^iso([/-]?ts)?[-/]?(9001|13485|14001|16949|26262|27001|45001|50001)(-\d+)?$/;
/** Automotive qualification grades ("aec-q100", "aec-q200"). */
const AEC_GRADE = /^aec-?q\d{3}$/;
/** Ingress-protection ratings ("ip67", "ip68k"). */
const IP_RATING = /^ip\d{2}k?$/;
/** CPU core names ("cortex-m3") — product-title boilerplate, not a part. */
const CPU_CORE = /^cortex-?[amr]\d{1,2}$/;
/** A file name ("ne555.pdf", "ld1117.fm", "mpu6050.c"). */
const FILE_NAME = /\.(pdf|jpe?g|png|gif|svg|html?|fm|zip|txt|c|h)$/;
/** A document date ("04-jul-2012"). */
const DATE_LIKE = /^\d{1,2}-[a-z]{3}-\d{2,4}$/;
/** A register/memory address as printed in a datasheet ("0x19", "0x3b"). */
const REGISTER_ADDRESS = /^0x[0-9a-f]+$/;
/**
 * A long run of pure hex characters is a hash/checksum (seen on manufacturer
 * asset/download links), not an MPN — a real MPN almost always has a letter
 * outside a-f.
 */
const HEX_HASH = /^[0-9a-f]{16,}$/;

/**
 * Whether a token is shaped like a part number. Requires both a letter and a
 * digit, which alone removes most prose; the rest is the filter list above.
 * Deliberately strict — a missed candidate costs one lead, a bad one reaches the
 * caller as a part number to go chase.
 */
const isMpnShaped = (token: string): boolean =>
  token.length >= MIN_TEXT_LEN &&
  token.length <= MAX_TEXT_LEN &&
  /[a-z]/.test(token) &&
  /[0-9]/.test(token) &&
  !SPEC_QUANTITY.test(token) &&
  !PACKAGE_CODE.test(token) &&
  !CRYSTAL_PACKAGE.test(token) &&
  !VARIANT_LIST.test(token) &&
  !URL_LIKE.test(token) &&
  !ISO_STANDARD.test(token) &&
  !AEC_GRADE.test(token) &&
  !IP_RATING.test(token) &&
  !CPU_CORE.test(token) &&
  !FILE_NAME.test(token) &&
  !DATE_LIKE.test(token) &&
  !REGISTER_ADDRESS.test(token) &&
  !HEX_HASH.test(token) &&
  !STOPWORDS.has(token);

/** MPN-shaped tokens in a piece of text, already normalized. */
const mpnLikeTokens = (text: string): string[] => {
  const out: string[] = [];
  for (const raw of text.normalize('NFKC').split(TOKEN_SPLIT)) {
    const token = normalizeMpn(raw).replace(TRIM_PUNCT, '');
    if (isMpnShaped(token)) out.push(token);
  }
  return out;
};

/** A title the provider cut short ("... (Covers MC9S12XE ..."). */
const TRUNCATED_TAIL = /\s*(\.{3}|…)\s*$/;

/**
 * MPN-shaped tokens in a page title. When the title was truncated, its last word
 * is dropped before tokenizing: it may have been cut mid-part-number, and a
 * clipped part number is exactly the corruption this module exists to keep out.
 */
const titleTokens = (title: string): string[] => {
  if (!TRUNCATED_TAIL.test(title)) return mpnLikeTokens(title);
  const words = title.replace(TRUNCATED_TAIL, '').trim().split(/\s+/);
  return mpnLikeTokens(words.slice(0, -1).join(' '));
};

// --- Assembly ---------------------------------------------------------------

type EvidenceByUrl = Map<string, CandidateEvidence>;

const distinctHosts = (evidence: EvidenceByUrl): number =>
  new Set([...evidence.values()].map((e) => e.host)).size;

/**
 * Mine candidate MPNs from a set of search results. Evidence is deduplicated per
 * (candidate, url, origin), so a part repeated on one page counts once for that
 * page but still gains from a second, independent source.
 *
 * Title spellings that differ only in punctuation are merged into one candidate,
 * kept in the spelling the most distinct trusted hosts printed. URL slugs attach
 * to the candidate with the same `alnumKey`; a slug with no matching title
 * spelling is dropped.
 */
export const extractCandidates = (
  results: TavilySearchResult[],
): ExtractedCandidate[] => {
  const titleHits = new Map<string, EvidenceByUrl>();
  const urlHits = new Map<string, EvidenceByUrl>();

  const record = (
    into: Map<string, EvidenceByUrl>,
    key: string,
    result: TavilySearchResult,
    host: string,
    origin: CandidateOrigin,
  ): void => {
    const evidence = into.get(key) ?? new Map<string, CandidateEvidence>();
    into.set(key, evidence);
    evidence.set(result.url, {
      url: result.url,
      host,
      domainClass: classifyDomain(result.url),
      origin,
    });
  };

  for (const result of results) {
    const host = hostOf(result.url);
    if (!host || !isTrustedPartPage(result.url)) continue;

    for (const token of titleTokens(result.title)) {
      // The same gate the forward lookup uses before it will search for an MPN.
      if (isSearchableMpn(token)) record(titleHits, token, result, host, 'title');
    }

    const slug = mpnFromUrl(host, result.url);
    if (slug) {
      const key = alnumKey(normalizeMpn(slug));
      if (key) record(urlHits, key, result, host, 'url');
    }
  }

  const spellingsByKey = new Map<string, [string, EvidenceByUrl][]>();
  for (const [spelling, evidence] of titleHits) {
    const key = alnumKey(spelling);
    spellingsByKey.set(key, [...(spellingsByKey.get(key) ?? []), [spelling, evidence]]);
  }

  // Most distinct hosts wins; ties go to the alphabetically first spelling so
  // the response is stable across identical result sets.
  const preferred = (a: [string, EvidenceByUrl], b: [string, EvidenceByUrl]) => {
    const byHosts = distinctHosts(b[1]) - distinctHosts(a[1]);
    return byHosts > 0 || (byHosts === 0 && b[0] < a[0]) ? b : a;
  };

  return [...spellingsByKey].map(([key, spellings]) => {
    const [mpn] = spellings.reduce(preferred);
    const evidence = [
      ...spellings.flatMap(([, e]) => [...e.values()]),
      ...(urlHits.get(key)?.values() ?? []),
    ];
    return { mpn, evidence };
  });
};
