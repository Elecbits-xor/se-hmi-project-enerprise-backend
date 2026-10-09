import { alnumKey } from './mpn.discovery.extract.js';

/**
 * Pure "could this be the part the caller meant?" test for the suggestions
 * returned on an MPN miss. A trusted title proves a candidate is a real part
 * number; this decides whether it is a plausible correction of the one typed,
 * so an unrelated part printed on the same page isn't offered as a fix.
 *
 * Compared on letters and digits only, since the commonest error is punctuation
 * ("MPU6050" for "MPU-6050"). Three ways to be related:
 *   - same letters and digits,
 *   - one is the base part of the other ("MCP2515" / "MCP2515-ISO"),
 *   - a small number of edits, counting a swapped adjacent pair as one
 *     ("IRFZ4N4" for "IRFZ44N").
 *
 * The thresholds are judgment calls, tuned by hand on real typos; expect to move
 * them once there is a labelled sample of BOM entries.
 *
 * No I/O — unit-testable in isolation.
 */

/** Shorter than this, a shared prefix is too generic to mean "same part" ("LM35" vs "LM358N"). */
const MIN_BASE_PART_LEN = 5;
/** The base part must cover most of the longer one — "ESP32" is a family, not a base part of "ESP32-WROOM-32E". */
const MIN_BASE_PART_RATIO = 0.6;
/** Allowed edits as a share of the longer key, never fewer than one. */
const MAX_EDIT_RATIO = 0.2;

/**
 * Optimal-string-alignment distance: Levenshtein, plus a swap of two adjacent
 * characters at cost 1. Plain Levenshtein charges a swap 2, which would reject
 * "TL027CP" for "TL072CP" on a short part number.
 */
const editDistance = (a: string, b: string): number => {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
};

/** Whether `candidate` is a plausible correction of the queried (normalized) MPN. */
export const isRelatedMpn = (candidate: string, queried: string): boolean => {
  const a = alnumKey(candidate);
  const b = alnumKey(queried);
  if (!a || !b) return false;
  if (a === b) return true;

  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (
    longer.startsWith(shorter) &&
    shorter.length >= MIN_BASE_PART_LEN &&
    shorter.length >= longer.length * MIN_BASE_PART_RATIO
  ) {
    return true;
  }

  return editDistance(a, b) <= Math.max(1, Math.floor(longer.length * MAX_EDIT_RATIO));
};
