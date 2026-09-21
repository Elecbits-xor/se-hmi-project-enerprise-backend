import {
  UOM_CODE_PREFIX,
  UOM_CODE_SLUG_MAX_LENGTH,
} from '../../shared/constants/constants.js';

/**
 * Turning a unit's name into its code. Pure, so the same rule serves the create path, a seed
 * script and a test without any of them reaching for a database.
 *
 * 'Nos' -> `uom-nos`, 'Square Feet' -> `uom-square-feet`, 'Metre (m)' -> `uom-metre-m`.
 *
 * The derivation is deliberately lossy and one-way. Two names can slug to the same code
 * ('Nos.' and 'Nos' both give `uom-nos`), and that collision is reported to the caller as a
 * 409 rather than silently suffixed with a number — `uom-nos-2` beside `uom-nos` is a pair
 * nobody can tell apart later, which is exactly what a master exists to prevent.
 */

/**
 * The slug half of a code: the name reduced to lower-case alphanumeric words joined by single
 * hyphens. Accents are folded first, so 'Mètre' and 'Metre' cannot become two units.
 *
 * Returns an empty string for a name with nothing to slug ('###'), which is how the request
 * schema rejects such a name before the insert reaches a primary key of just `uom-`.
 */
export const uomSlugOf = (name: string): string =>
  name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, UOM_CODE_SLUG_MAX_LENGTH)
    // Truncating can leave a trailing hyphen behind ('very-long-name-' at the cut), which the
    // table's code CHECK would reject.
    .replace(/-+$/, '');

/** The code a unit created under this name gets. */
export const uomCodeOf = (name: string): string => `${UOM_CODE_PREFIX}${uomSlugOf(name)}`;

/**
 * What a code in a URL means. Codes are stored canonically, so a caller who types
 * `/uoms/UOM-NOS` or pastes one with a stray space is asking about `uom-nos` rather than about
 * nothing — folding here is the difference between an answer and a 404 that looks like the unit
 * was deleted.
 */
export const normalizeUomCode = (code: string): string => code.trim().toLowerCase();
