import type { StorageRuleLevel } from '../../shared/constants/constants.js';
import { nodeKey, ruleAllows, type EffectiveRule } from './storage-rules.resolve.js';

/**
 * Where a part should be put away, by the category rules: pure, so the ranking can be read (and
 * tested) apart from the reads that feed it.
 *
 * Every storable bin is returned, best first, each saying how well it fits. Nothing is hidden: a
 * bin whose rule excludes the part is still a place a person may choose, knowingly.
 */

/** How a bin's category rule treats a part. */
export type BinFit =
  // The rule names the part's category: the bin is meant for it.
  | 'match'
  // No rule up the chain, or one that takes anything: allowed, not meant for it.
  | 'open'
  // The rule takes only other categories.
  | 'mismatch';

export type PutawayBin = {
  id: string;
  code: string;
  name: string;
  allowsMixedItems: boolean;
};

export type BinHolding = {
  // Units of THIS part already in the bin.
  thisPart: number;
  // Other parts in the bin, counted.
  otherParts: number;
};

export type PutawaySuggestion = {
  binId: string;
  binCode: string;
  binName: string;
  fit: BinFit;
  // The location the deciding rule is set on; null when no rule applies.
  ruleSource: { level: StorageRuleLevel; code: string; name: string } | null;
  // What the deciding rule takes, so a mismatch can say "this bin takes Capacitor".
  ruleCategories: Array<{ code: string; name: string }>;
  thisPartQuantity: number;
  // A single-item bin already holding another part: it would refuse this one.
  isTakenByOther: boolean;
};

const fitOf = (rule: EffectiveRule | undefined, categoryCode: string): BinFit => {
  if (!rule || !rule.source || rule.mode === 'any') return 'open';
  return ruleAllows(rule, categoryCode) ? 'match' : 'mismatch';
};

const FIT_ORDER: Record<BinFit, number> = { match: 0, open: 1, mismatch: 2 };

/**
 * The bins, best first: a bin meant for the category before an open one, before one whose rule
 * excludes it. Within each, a bin that cannot take the part (single-item, holding another) goes
 * last, and one already holding this part goes first, so a part collects in one place rather than
 * scattering across every open bin. Then by code, so the order is stable.
 */
export const rankPutawayBins = (
  bins: PutawayBin[],
  effective: Map<string, EffectiveRule>,
  categoryCode: string,
  holdings: Map<string, BinHolding>,
): PutawaySuggestion[] =>
  bins
    .map((bin): PutawaySuggestion => {
      const rule = effective.get(nodeKey({ level: 'bin', id: bin.id }));
      const holding = holdings.get(bin.id) ?? { thisPart: 0, otherParts: 0 };
      return {
        binId: bin.id,
        binCode: bin.code,
        binName: bin.name,
        fit: fitOf(rule, categoryCode),
        ruleSource: rule?.source
          ? { level: rule.source.level, code: rule.source.code, name: rule.source.name }
          : null,
        ruleCategories:
          rule?.mode === 'only'
            ? rule.categories.map((category) => ({
                code: category.code,
                name: category.name,
              }))
            : [],
        thisPartQuantity: holding.thisPart,
        isTakenByOther: !bin.allowsMixedItems && holding.otherParts > 0,
      };
    })
    .sort(
      (a, b) =>
        FIT_ORDER[a.fit] - FIT_ORDER[b.fit] ||
        Number(a.isTakenByOther) - Number(b.isTakenByOther) ||
        Number(b.thisPartQuantity > 0) - Number(a.thisPartQuantity > 0) ||
        a.binCode.localeCompare(b.binCode),
    );
