import {
  PACKAGING_CODE_PREFIX,
  PACKAGING_CODE_SLUG_MAX_LENGTH,
} from '../../shared/constants/constants.js';

/**
 * Turning a packaging's name into its code. Pure, so the same rule serves the create path, the
 * seed script and a test without any of them reaching for a database.
 *
 * 'Reel' -> `pkg-reel`, 'Cut Tape' -> `pkg-cut-tape`, 'Anti-static Bag' -> `pkg-anti-static-bag`.
 *
 * The twin of `uomCodeOf`, deliberately kept as its own function rather than shared: the two lists
 * have different prefixes and may later diverge on length or on what a name may contain, and a
 * shared helper would make one list's rule a hidden constraint on the other.
 *
 * The derivation is lossy and one-way. Two names can slug to the same code ('Cut Tape' and
 * 'Cut-tape'), and that collision is reported to the caller as a 409 rather than silently
 * suffixed — `pkg-reel-2` beside `pkg-reel` is a pair nobody can tell apart later.
 */
export const packagingSlugOf = (name: string): string =>
  name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, PACKAGING_CODE_SLUG_MAX_LENGTH)
    // Truncating can leave a trailing hyphen behind ('very-long-name-' at the cut), which the
    // table's code CHECK would reject.
    .replace(/-+$/, '');

/**
 * The symbol a packaging created under this name gets: the name, lower-cased. Unlike a UOM symbol
 * — an abbreviation someone chooses (`kg`, `nos`) — a packaging's reads as a word in a sentence
 * ("10000 pcs on 2 reels"), so there is nothing to invent and nothing to disagree about.
 *
 * Derived on create like the code, but NOT frozen with it: the platform can correct a symbol
 * afterwards, because nothing stores it — it is printed, not referenced.
 */
export const packagingSymbolOf = (name: string): string => name.trim().toLowerCase();

/** The code a packaging created under this name gets. */
export const packagingCodeOf = (name: string): string =>
  `${PACKAGING_CODE_PREFIX}${packagingSlugOf(name)}`;

/**
 * What a code in a URL means. Codes are stored canonically, so a caller who types `/PKG-REEL` or
 * pastes one with a stray space is asking about `pkg-reel` rather than about nothing.
 */
export const normalizePackagingCode = (code: string): string => code.trim().toLowerCase();
