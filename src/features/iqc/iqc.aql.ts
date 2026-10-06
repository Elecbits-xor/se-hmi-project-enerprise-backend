import type { IqcInspectionLevel } from '../../shared/constants/constants.js';
import type { AqlBracket } from './iqc.types.js';

/**
 * ISO 2859-1 (ANSI/ASQ Z1.4) single sampling, normal inspection — the tables the default AQL
 * plan is generated from.
 *
 * Pure: no I/O, no DI. It exists so the seeded brackets are COMPUTED from the standard rather
 * than typed in. The hand-typed table it replaced was labelled "Level II" and matched no level of
 * the standard (a lot of 20,000 asked for 125 samples with 7 allowed to fail), and nothing could
 * catch that because there was nothing to check it against.
 */

/** Table I lot-size ranges; the last is open-ended. */
const LOT_RANGES: readonly [number, number][] = [
  [2, 8],
  [9, 15],
  [16, 25],
  [26, 50],
  [51, 90],
  [91, 150],
  [151, 280],
  [281, 500],
  [501, 1200],
  [1201, 3200],
  [3201, 10000],
  [10001, 35000],
  [35001, 150000],
  [150001, 500000],
  [500001, Number.MAX_SAFE_INTEGER],
];

/** Sample-size code letters in order. The standard skips I and O. */
const CODE_LETTERS = 'ABCDEFGHJKLMNPQR'.split('');
const SAMPLE_SIZES = [
  2, 3, 5, 8, 13, 20, 32, 50, 80, 125, 200, 315, 500, 800, 1250, 2000,
];

/** Table I: the code letter per lot range, for each inspection level. */
const LEVEL_LETTERS: Record<IqcInspectionLevel, string> = {
  'S-1': 'AAAABBBBCCCCDDD',
  'S-2': 'AAABBBCCCDDDEEE',
  'S-3': 'AABBCCDDEEFFGGH',
  'S-4': 'AABCCDEEFGGHJJK',
  I: 'AABCCDEFGHJKLMN',
  II: 'ABCDEFGHJKLMNPQ',
  III: 'BCDEFGHJKLMNPQR',
};

/**
 * Table II-A has a fixed ladder of Ac/Re pairs, and each AQL in the preferred series starts that
 * ladder one code letter later than the next-larger AQL. So a column is fully described by the
 * letter its 0/1 plan sits on, which is what this maps.
 */
const ZERO_ONE_LETTER_INDEX: Record<string, number> = {
  '6.5': 0,
  '4.0': 1,
  '2.5': 2,
  '1.5': 3,
  '1.0': 4,
  '0.65': 5,
  '0.40': 6,
  '0.25': 7,
  '0.15': 8,
  '0.10': 9,
  '0.065': 10,
  '0.040': 11,
  '0.025': 12,
  '0.015': 13,
  '0.010': 14,
};
const LADDER: readonly [number, number][] = [
  [1, 2],
  [2, 3],
  [3, 4],
  [5, 6],
  [7, 8],
  [10, 11],
  [14, 15],
  [21, 22],
];

export type IsoAql = keyof typeof ZERO_ONE_LETTER_INDEX;
export const ISO_AQLS = Object.keys(ZERO_ONE_LETTER_INDEX) as IsoAql[];

export type IsoSamplingPlan = { sampleSize: number; ac: number; re: number };

/**
 * The plan one AQL column gives at one code letter, with the table's arrows followed.
 *
 * Above the 0/1 cell the arrow points down to it. The two cells between 0/1 and 1/2 point up and
 * down respectively. Past the last ladder cell the arrow points up. Following an arrow changes
 * the sample size as well as Ac/Re — that is the standard, not an approximation.
 */
const planAt = (aql: IsoAql, letterIndex: number): IsoSamplingPlan => {
  const start = ZERO_ONE_LETTER_INDEX[aql]!;
  const at = (index: number, ac: number, re: number) => ({
    sampleSize: SAMPLE_SIZES[index]!,
    ac,
    re,
  });

  if (letterIndex <= start) return at(start, 0, 1);
  if (letterIndex === start + 1) return at(start, 0, 1);
  if (letterIndex === start + 2) {
    // The down arrow needs a 1/2 cell below it. On the bottom row (R at AQL 0.015) there is none,
    // and the standard points up to the 0/1 plan instead.
    return start + 3 < SAMPLE_SIZES.length
      ? at(start + 3, ...LADDER[0]!)
      : at(start, 0, 1);
  }

  const rung = Math.min(letterIndex - (start + 3), LADDER.length - 1);
  const index = Math.min(start + 3 + rung, SAMPLE_SIZES.length - 1);
  return at(index, ...LADDER[rung]!);
};

/** The code letter for a lot size at an inspection level (Table I). */
export const codeLetterFor = (lotSize: number, level: IqcInspectionLevel): string => {
  const rangeIndex = LOT_RANGES.findIndex(
    ([min, max]) => lotSize >= min && lotSize <= max,
  );
  const letters = LEVEL_LETTERS[level];
  return letters[rangeIndex === -1 ? 0 : rangeIndex]!;
};

/** One AQL's single normal plan for a lot size and inspection level. */
export const isoSamplingPlan = (
  lotSize: number,
  level: IqcInspectionLevel,
  aql: IsoAql,
): IsoSamplingPlan & { codeLetter: string } => {
  const codeLetter = codeLetterFor(lotSize, level);
  return { codeLetter, ...planAt(aql, CODE_LETTERS.indexOf(codeLetter)) };
};

/**
 * One bracket per Table I lot range, with separate AQLs for critical, major and minor defects.
 *
 * A bracket stores ONE sample size, but the three AQL columns can resolve to different ones
 * through the arrows. The bracket takes the LARGEST and keeps each severity's own Ac/Re: judging
 * a plan's acceptance number on more samples than it needs is stricter, never looser, so no lot
 * passes that the standard would have rejected. A sample larger than the lot means inspect every
 * unit, which is how the task generator already caps it.
 */
export const isoBrackets = (
  level: IqcInspectionLevel,
  aql: { critical: IsoAql; major: IsoAql; minor: IsoAql },
): AqlBracket[] =>
  LOT_RANGES.map(([min, max], rangeIndex) => {
    const codeLetter = LEVEL_LETTERS[level][rangeIndex]!;
    const letterIndex = CODE_LETTERS.indexOf(codeLetter);
    const critical = planAt(aql.critical, letterIndex);
    const major = planAt(aql.major, letterIndex);
    const minor = planAt(aql.minor, letterIndex);
    return {
      min,
      max,
      code: codeLetter,
      sample: Math.max(critical.sampleSize, major.sampleSize, minor.sampleSize),
      cAc: critical.ac,
      cRe: critical.re,
      mAc: major.ac,
      mRe: major.re,
      nAc: minor.ac,
      nRe: minor.re,
    };
  })
    // Adjacent ranges that resolve to the same letter are one bracket, not two copies of it.
    .reduce<AqlBracket[]>((merged, bracket) => {
      const last = merged[merged.length - 1];
      if (last && last.code === bracket.code) {
        last.max = bracket.max;
        return merged;
      }
      merged.push(bracket);
      return merged;
    }, []);
