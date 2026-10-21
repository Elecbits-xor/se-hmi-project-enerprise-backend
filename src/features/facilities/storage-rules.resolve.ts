import type {
  StorageRuleLevel,
  StorageRuleMode,
} from '../../shared/constants/constants.js';

/**
 * Which category rule governs each storage location. Pure: given the locations of a warehouse
 * and the rules stored on them, it answers for every location without touching the database,
 * so the list screen, the change preview and (later) the put-away check all agree by
 * construction.
 *
 * A location's rule is its own, else the nearest one walking up the tree. Levels are skippable
 * (a bin may hang straight off a zone), so "up" follows whichever parent the location records,
 * not a fixed bin, shelf, rack, aisle, zone ladder. No rule anywhere up the chain means anything
 * may be stored.
 */

export type StorageNodeRef = { level: StorageRuleLevel; id: string };

export type StorageNode = StorageNodeRef & {
  code: string;
  name: string;
  parent: StorageNodeRef | null;
};

export type RuleCategory = { id: string; code: string; name: string; status: string };

export type StoredRule = { mode: StorageRuleMode; categories: RuleCategory[] };

export type EffectiveRule = StoredRule & {
  // Where the rule is set. Null when nothing up the chain has one (anything may be stored).
  source: (StorageNodeRef & { code: string; name: string }) | null;
};

/** The one key a location is known by across levels: ids are unique per table, not overall. */
export const nodeKey = (ref: StorageNodeRef): string => `${ref.level}:${ref.id}`;

/** A location's parent, from the one parent column it has set. Null = straight off the warehouse. */
export const parentOf = (
  level: StorageRuleLevel,
  row: {
    zoneId?: string | null;
    aisleId?: string | null;
    rackId?: string | null;
    shelfId?: string | null;
  },
): StorageNodeRef | null => {
  const candidates: Array<[StorageRuleLevel, string | null | undefined]> = {
    zone: [],
    aisle: [['zone', row.zoneId]],
    rack: [
      ['aisle', row.aisleId],
      ['zone', row.zoneId],
    ],
    shelf: [
      ['rack', row.rackId],
      ['aisle', row.aisleId],
      ['zone', row.zoneId],
    ],
    bin: [
      ['shelf', row.shelfId],
      ['rack', row.rackId],
      ['aisle', row.aisleId],
      ['zone', row.zoneId],
    ],
  }[level] as Array<[StorageRuleLevel, string | null | undefined]>;
  const found = candidates.find(([, id]) => Boolean(id));
  return found ? { level: found[0], id: found[1] as string } : null;
};

const OPEN: EffectiveRule = { mode: 'any', categories: [], source: null };

// Deeper than any real chain (five levels); a guard against a cycle written by hand.
const MAX_DEPTH = 8;

/** Every location's effective rule, keyed by `nodeKey`. */
export const resolveEffectiveRules = (
  nodes: StorageNode[],
  rules: Map<string, StoredRule>,
): Map<string, EffectiveRule> => {
  const byKey = new Map(nodes.map((node) => [nodeKey(node), node]));
  const resolved = new Map<string, EffectiveRule>();

  const resolve = (node: StorageNode, depth: number): EffectiveRule => {
    const key = nodeKey(node);
    const known = resolved.get(key);
    if (known) return known;

    const own = rules.get(key);
    let effective: EffectiveRule;
    if (own) {
      effective = {
        ...own,
        source: { level: node.level, id: node.id, code: node.code, name: node.name },
      };
    } else {
      const parent = node.parent ? byKey.get(nodeKey(node.parent)) : undefined;
      effective = parent && depth < MAX_DEPTH ? resolve(parent, depth + 1) : OPEN;
    }
    resolved.set(key, effective);
    return effective;
  };

  for (const node of nodes) resolve(node, 0);
  return resolved;
};

/** Whether a material filed under `categoryCode` may be stored under this rule. */
export const ruleAllows = (rule: StoredRule, categoryCode: string): boolean =>
  rule.mode === 'any' ||
  rule.categories.some(
    (category) => category.code.toLowerCase() === categoryCode.toLowerCase(),
  );
