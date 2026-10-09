/**
 * Pure helpers for the web-based MPN existence check: MPN validation,
 * exact-token matching (never substrings), domain trust classification, and
 * packaging-suffix stripping. No I/O — imported by mpn.tavily.ts and unit-testable.
 *
 * MPNs reach here already normalized by the shared `normalizeMpn` (trimmed +
 * lowercased), so everything below works in lowercase and never re-normalizes.
 */

export type DomainClass =
  'manufacturer' | 'distributor' | 'reference' | 'marketplace' | 'unknown';

/** The fields of a search result the existence check reads. A provider result
 *  carrying more (e.g. the page body) satisfies this structurally. */
export interface SearchResult {
  title: string;
  url: string;
}

export type MatchLocation = 'title' | 'url';

// --- MPN validation (normalization is the shared normalizeMpn) --------------

/**
 * Characters legitimately found in electronic-component MPNs. The comma is
 * intentional — some manufacturers put the packaging code after a comma
 * (Nexperia "pemd10,115"). Quotes, semicolons, spaces, angle brackets etc. stay
 * disallowed, so a bad/injection value can never reach the search provider.
 * Lowercase because MPNs arrive already normalized by the shared `normalizeMpn`.
 */
const MPN_ALLOWED = /^[a-z0-9][a-z0-9\-_./+#,]*$/;
const MIN_LEN = 3;
const MAX_LEN = 64;

/**
 * Whether an already-normalized MPN (trimmed + lowercased by the shared
 * `normalizeMpn`) is safe and plausible enough to send to the search provider.
 * Rejects garbage, single-letter noise, non-ASCII look-alikes, and injection
 * attempts. Normalization is NOT done here — this only gates the network call.
 */
export const isSearchableMpn = (mpn: string): boolean =>
  mpn.length >= MIN_LEN &&
  mpn.length <= MAX_LEN &&
  !/[^\x20-\x7E]/.test(mpn) && // non-ASCII -> confusable, reject rather than guess
  MPN_ALLOWED.test(mpn) &&
  (/[0-9]/.test(mpn) || mpn.replace(/[^a-z]/g, '').length >= 3);

// --- Exact-token matching (whole token, never substrings) ------------------

const tokenize = (text: string): string[] =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^a-z0-9\-_./+#,]+/)
    .filter((t) => t.length > 0);

const decodeSafe = (url: string): string => {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
};

/** True only if a WHOLE token equals the MPN — "tps5430" never matches "tps54302". */
export const containsExactToken = (text: string, mpn: string): boolean => {
  if (!mpn) return false;
  for (const token of tokenize(text)) {
    if (token === mpn) return true;
    const stripped = token.replace(/^[\-_./+#]+|[\-_./+#]+$/g, '');
    if (stripped === mpn) return true;
    if (token.includes('/') || token.includes('.')) {
      for (const segment of token.split(/[/.]+/)) if (segment === mpn) return true;
    }
  }
  return false;
};

/**
 * Which of title / url carry the exact MPN token.
 *
 * The page BODY is deliberately not consulted. Title and URL say what a page is
 * *about*; the body can name anything — a family, a substitute, a cross
 * reference — and that difference is not cosmetic. DigiKey prints
 * "Base Product Number  ESP32-S0" in the body of the ESP32-S0WD product page, so
 * matching on body text confirmed ESP32-S0, a family label nobody can order.
 *
 * Measured on 54 real+fabricated MPNs, dropping the body cost nothing: every
 * genuine part was carried by a title or URL on some trusted source.
 */
export const matchLocations = (r: SearchResult, mpn: string): MatchLocation[] => {
  const where: MatchLocation[] = [];
  if (containsExactToken(r.title, mpn)) where.push('title');
  if (containsExactToken(decodeSafe(r.url), mpn)) where.push('url');
  return where;
};

// --- Packaging / reel suffix -----------------------------------------------

/**
 * The base part number with a trailing packaging/reel suffix stripped
 * ("smbj5.0a/tr7" -> "smbj5.0a", "pemd10,115" -> "pemd10"), or null if there is
 * nothing safe to strip. Conservative — only clearly-packaging suffixes, so two
 * genuinely different parts are never collapsed. Expects a normalized MPN.
 */
export const basePart = (mpn: string): string | null => {
  const base = mpn
    .replace(/\/(tr\d{0,3}|t|reel|bulk)$/i, '')
    .replace(/,\d{2,4}$/, '')
    .replace(/-(tr|reel)$/i, '');
  return base !== mpn && base.length >= MIN_LEN ? base : null;
};

// --- Domain trust classification -------------------------------------------

const MANUFACTURER_DOMAINS: readonly string[] = [
  'ti.com',
  'st.com',
  'analog.com',
  'microchip.com',
  'nxp.com',
  'infineon.com',
  'onsemi.com',
  'renesas.com',
  'skyworksinc.com',
  'nordicsemi.com',
  'silabs.com',
  'diodes.com',
  'vishay.com',
  'rohm.com',
  'toshiba.semicon-storage.com',
  'murata.com',
  'tdk.com',
  'kemet.com',
  'yageo.com',
  'samsungsem.com',
  'bourns.com',
  'littelfuse.com',
  'te.com',
  'molex.com',
  'amphenol.com',
  'espressif.com',
  'raspberrypi.com',
  'latticesemi.com',
  'intel.com',
  'amd.com',
  'monolithicpower.com',
  'semtech.com',
  'qorvo.com',
  'melexis.com',
  'ams-osram.com',
  'maximintegrated.com',
  'cypress.com',
  'xilinx.com',
  'broadcom.com',
  'nisshinbo-microdevices.co.jp',
  'we-online.com',
  'abracon.com',
  'chilisin.com',
  'brightking.com',
  'panasonic.com',
  'nichicon.com',
  'wurth-elektronik.de',
];

const DISTRIBUTOR_DOMAINS: readonly string[] = [
  'digikey.com',
  'digikey.in',
  'digikey.co.uk',
  'mouser.com',
  'mouser.in',
  'arrow.com',
  'avnet.com',
  'farnell.com',
  'newark.com',
  'element14.com',
  'rs-online.com',
  'rsdelivers.com',
  'tme.eu',
  'lcsc.com',
  'chip1stop.com',
  'verical.com',
  'future.com',
  'futureelectronics.com',
  'rutronik24.com',
  'sourcengine.com',
  'heilind.com',
  'ttiinc.com',
  'masterelectronics.com',
  'onlinecomponents.com',
  'win-source.net',
  'corestaff.co.jp',
  'symmetryelectronics.com',
];

const REFERENCE_DOMAINS: readonly string[] = [
  'octopart.com',
  'findchips.com',
  'oemsecrets.com',
  'alldatasheet.com',
  'datasheetspdf.com',
  'datasheets.com',
  'ultralibrarian.com',
  'snapeda.com',
  'componentsearchengine.com',
  'z2data.com',
  'siliconexpert.com',
];

const MARKETPLACE_DOMAINS: readonly string[] = [
  'ebay.com',
  'ebay.co.uk',
  'aliexpress.com',
  'alibaba.com',
  'amazon.com',
  'amazon.in',
  'amazon.co.uk',
  'etsy.com',
  'wish.com',
  'made-in-china.com',
  'dhgate.com',
  'indiamart.com',
  'temu.com',
];

const OCTOPART_DOMAIN = 'octopart.com';

/**
 * Curated high-signal domains for the SCOPED existence search (Tavily
 * `include_domains`). Asking "does this MPN appear on these sources?" is far more
 * reliable than an open-web search, whose ranking can surface unrelated retail
 * pages for a bare MPN. Deliberately short.
 */
export const TRUSTED_SEARCH_DOMAINS: readonly string[] = [
  // distributors
  'digikey.com',
  'mouser.com',
  'lcsc.com',
  'arrow.com',
  'farnell.com',
  'newark.com',
  'rs-online.com',
  'rsdelivers.com',
  'tme.eu',
  'element14.com',
  'ttiinc.com',
  // aggregator
  'octopart.com',
  // high-volume manufacturers
  'ti.com',
  'st.com',
  'analog.com',
  'microchip.com',
  'nxp.com',
  'infineon.com',
  'vishay.com',
  'yageo.com',
  'murata.com',
  'we-online.com',
];

const hostnameOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

const matchesSuffix = (host: string, domain: string): boolean =>
  host === domain || host.endsWith('.' + domain);

/** Classify a URL's registrable domain ("www.ti.com" -> "manufacturer"). */
export const classifyDomain = (url: string): DomainClass => {
  const host = hostnameOf(url);
  if (!host) return 'unknown';
  if (MANUFACTURER_DOMAINS.some((d) => matchesSuffix(host, d))) return 'manufacturer';
  if (DISTRIBUTOR_DOMAINS.some((d) => matchesSuffix(host, d))) return 'distributor';
  if (MARKETPLACE_DOMAINS.some((d) => matchesSuffix(host, d))) return 'marketplace';
  if (REFERENCE_DOMAINS.some((d) => matchesSuffix(host, d))) return 'reference';
  return 'unknown';
};

/** True if the URL's host is octopart.com or a subdomain. */
export const isOctopartUrl = (url: string): boolean => {
  const host = hostnameOf(url);
  return host === OCTOPART_DOMAIN || (!!host && host.endsWith('.' + OCTOPART_DOMAIN));
};

// --- Specific-part URLs -----------------------------------------------------

/**
 * Two kinds of page sit on trusted domains yet prove nothing about a part
 * number, and both defeat every other signal we have — the domain is trusted and
 * the token really is present, so `classifyDomain` + `matchLocations` both say
 * "confirmed":
 *
 *   1. AGGREGATION pages name a GROUP of parts, so the group's label matches the
 *      query by construction. DigiKey's
 *      /products/base-product/espressif-systems/1904/ESP32-S0/313248 is titled
 *      "ESP32-S0" while the only orderable parts under it are ESP32-S0WD and
 *      friends — searching "esp32-s0" confirmed a part that does not exist.
 *   2. USER-GENERATED pages inherit their parent's trust through the suffix match
 *      in `classifyDomain`: community.st.com and e2e.ti.com classify as
 *      `manufacturer`, so a forum post typo'ing a part number reads as
 *      manufacturer-grade proof.
 *
 * Both lists are deliberately narrow. Over-blocking costs real parts, and the
 * existence check should fail toward "real" — so each entry below is a shape
 * observed to carry a matchable token, not a guess. Datasheet PDFs
 * (ti.com/lit/ds/…, farnell.com/datasheets/…) are NOT excluded: a datasheet
 * naming an exact MPN is legitimate evidence.
 */
const AGGREGATE_PATH_SEGMENTS: readonly string[] = [
  'base-product', // DigiKey product family
  'category', // LCSC, RS Delivers
  'product-category', // TI, Analog Devices
  'product-table', // Infineon
  'productnavigator', // Würth
  'electronic-parts', // Octopart category tree
  'katalog', // TME
  'filter', // DigiKey category filter
  'browse', // TTI
  'search',
  'tag',
  'buy', // RS Delivers landing pages
  'c', // Mouser / element14 / Farnell / Newark category browse
];

/**
 * Matched as whole path SEGMENTS, never substrings: RS Online's product URL
 * /web/p/voltage-regulators/<id> contains the word "category" nowhere, but a
 * naive substring rule over words like these would break sibling shapes.
 */
const AGGREGATE_PATH = new RegExp(
  `(?:^|/)(?:${AGGREGATE_PATH_SEGMENTS.join('|')})(?:/|$)`,
);

/** ST lists a family's parts at `<family>/products.html`; the part page is `<part>.html`. */
const AGGREGATE_PAGE = /\/products\.html$/;

/** Host prefixes whose content is written by users, not the vendor. */
const USER_CONTENT_HOSTS: readonly string[] = ['community.', 'forum.', 'e2e.', 'ez.'];

const pathnameOf = (url: string): string | null => {
  try {
    return decodeURIComponent(new URL(url).pathname).toLowerCase();
  } catch {
    return null;
  }
};

/**
 * Whether a URL identifies one specific part, rather than a group of parts or a
 * user-written page. An unparseable URL is not specific — we cannot vouch for
 * what it points at.
 */
export const isSpecificPartUrl = (url: string): boolean => {
  const host = hostnameOf(url);
  if (!host || USER_CONTENT_HOSTS.some((prefix) => host.startsWith(prefix))) return false;

  const path = pathnameOf(url);
  return path !== null && !AGGREGATE_PATH.test(path) && !AGGREGATE_PAGE.test(path);
};

const TRUSTED_FOR_EXISTENCE = new Set<DomainClass>(['manufacturer', 'distributor']);

/**
 * The one definition of "a page whose title or URL may vouch for a part number":
 * a single-part page on a manufacturer or distributor domain, or on Octopart.
 * The existence check (Tier 2) and candidate mining both use it, so a candidate
 * is held to exactly the standard that would have confirmed it.
 */
export const isTrustedPartPage = (url: string): boolean =>
  isSpecificPartUrl(url) &&
  (TRUSTED_FOR_EXISTENCE.has(classifyDomain(url)) || isOctopartUrl(url));
