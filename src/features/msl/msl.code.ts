import { MSL_CODE_SLUG_MAX_LENGTH } from '../../shared/constants/constants.js';

/**
 * Turning a level's name into its code, and a supplier's string into the same code.
 *
 * Pure, so the enrichment mapper, the backfill script, the create path and a test all derive the
 * value the same way without reaching for a database.
 */

/**
 * The code a level created under this name gets: 'MSL 5A' -> `msl-5a`, 'Not Applicable' ->
 * `msl-not-applicable`.
 *
 * Unlike a unit or a packaging, there is no separate prefix to add — the standard's own names
 * already start with 'MSL', so slugging the name produces the prefix. 'Not Applicable' is the one
 * that does not, and it is prefixed below so every code reads the same way in a log or a URL.
 */
export const mslCodeOf = (name: string): string => {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MSL_CODE_SLUG_MAX_LENGTH)
    .replace(/-+$/, '');

  return slug.startsWith('msl-') || slug === 'msl' ? slug : `msl-${slug}`;
};

/**
 * What a code in a URL means. Codes are stored canonically, so a caller who types `/MSL-3` or
 * pastes one with a stray space is asking about `msl-3` rather than about nothing.
 */
export const normalizeMslCode = (code: string): string => code.trim().toLowerCase();

/**
 * A supplier's own wording turned into one of our codes — `1  (Unlimited)` -> `msl-1`,
 * `5A  (24 Hours)` -> `msl-5a`, `Not Applicable` -> `msl-not-applicable`.
 *
 * Only the LEVEL is read. The floor life in the brackets is deliberately discarded: it is already
 * on the level's own row, and storing DigiKey's phrasing against every component would duplicate
 * one fact a hundred and sixty times and let the copies drift the day they reword it.
 *
 * **An unrecognised string returns undefined rather than inventing a level.** A typo or a new
 * wording must leave the component unclassified and be visible in a log, because a level nobody
 * can tell from a real one is worse than a null — somebody eventually bakes a reel by it.
 */
export const mslCodeFromSupplier = (
  raw: string | null | undefined,
): string | undefined => {
  const text = raw?.trim();
  if (!text) return undefined;

  if (/^not\s*applicable$/i.test(text)) return 'msl-not-applicable';

  // The level is the leading token: a digit, optionally followed by one letter ('5A').
  const match = /^(?:msl\s*)?([1-6][a-z]?)\b/i.exec(text);
  return match ? `msl-${match[1].toLowerCase()}` : undefined;
};
