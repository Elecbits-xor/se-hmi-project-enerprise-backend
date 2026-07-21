/**
 * Pure helpers for the web-based MPN existence check: MPN normalization,
 * exact-token matching (never substrings), domain trust classification, and
 * packaging-suffix stripping. No I/O — imported by mpn.tavily.ts and unit-testable.
 */

export type DomainClass =
  | 'manufacturer'
  | 'distributor'
  | 'reference'
  | 'marketplace'
  | 'unknown';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export type MatchLocation = 'title' | 'snippet' | 'url';

// --- MPN normalize / validate ----------------------------------------------

/**
 * Characters legitimately found in electronic-component MPNs. The comma is
 * intentional — some manufacturers put the packaging code after a comma
 * (Nexperia "PEMD10,115"). Quotes, semicolons, spaces, angle brackets etc. stay
 * disallowed, so a bad/injection value can never reach the search provider.
 */
const MPN_ALLOWED = /^[A-Z0-9][A-Z0-9\-_./+#,]*$/;
const MIN_LEN = 3;
const MAX_LEN = 64;

/** NFKC-fold, strip zero-width / soft-hyphen characters, uppercase, trim. */
export const normalizeMpn = (raw: string): string =>
  raw
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u2028\u2029\uFEFF\u00AD]/g, '')
    .trim()
    .toUpperCase();

export interface MpnValidation {
  ok: boolean;
  normalized: string;
}

/** Validate + normalize an MPN. Rejects garbage, look-alikes, and injection. */
export const validateMpn = (raw: string): MpnValidation => {
  const normalized = normalizeMpn(raw);
  const ok =
    normalized.length >= MIN_LEN &&
    normalized.length <= MAX_LEN &&
    !/[^\x20-\x7E]/.test(normalized) && // non-ASCII after NFKC -> confusable
    MPN_ALLOWED.test(normalized) &&
    (/[0-9]/.test(normalized) || normalized.replace(/[^A-Z]/g, '').length >= 3);
  return { ok, normalized };
};

// --- Exact-token matching (whole token, never substrings) ------------------

const tokenize = (text: string): string[] =>
  text
    .normalize('NFKC')
    .toUpperCase()
    .split(/[^A-Z0-9\-_./+#,]+/)
    .filter((t) => t.length > 0);

const decodeSafe = (url: string): string => {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
};

/** True only if a WHOLE token equals the MPN — "TPS5430" never matches "TPS54302". */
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

/** Which of title / snippet / url carry the exact MPN token. */
export const matchLocations = (r: SearchResult, mpn: string): MatchLocation[] => {
  const where: MatchLocation[] = [];
  if (containsExactToken(r.title, mpn)) where.push('title');
  if (containsExactToken(r.snippet, mpn)) where.push('snippet');
  if (containsExactToken(decodeSafe(r.url), mpn)) where.push('url');
  return where;
};

// --- Packaging / reel suffix -----------------------------------------------

/**
 * The base part number with a trailing packaging/reel suffix stripped
 * ("SMBJ5.0A/TR7" -> "SMBJ5.0A", "PEMD10,115" -> "PEMD10"), or null if there is
 * nothing safe to strip. Conservative — only clearly-packaging suffixes, so two
 * genuinely different parts are never collapsed. Expects a normalized MPN.
 */
export const basePart = (mpn: string): string | null => {
  const base = mpn
    .replace(/\/(TR\d{0,3}|T|REEL|BULK)$/i, '')
    .replace(/,\d{2,4}$/, '')
    .replace(/-(TR|REEL)$/i, '');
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
