import type { StoredPart, StoredRuleRow } from './storage-rules.repository.js';
import {
  nodeKey,
  type EffectiveRule,
  type StorageNode,
  type StoredRule,
} from './storage-rules.resolve.js';
import type { PutawaySuggestion } from './storage-rules.suggest.js';
import type {
  PutawaySuggestions,
  StorageLocationRule,
  StorageRulesPreview,
} from './storage-rules.types.js';

/**
 * Row -> response mappers for storage category rules. Pure, no I/O, so the service stays rules
 * + orchestration, and each return type is the Zod-inferred DTO.
 */

/** The flat rule rows (one per category) folded into one rule per location, keyed by `nodeKey`. */
export const toStoredRules = (rows: StoredRuleRow[]): Map<string, StoredRule> => {
  const rules = new Map<string, StoredRule>();
  for (const row of rows) {
    const key = row.zoneId
      ? nodeKey({ level: 'zone', id: row.zoneId })
      : row.aisleId
        ? nodeKey({ level: 'aisle', id: row.aisleId })
        : row.rackId
          ? nodeKey({ level: 'rack', id: row.rackId })
          : row.shelfId
            ? nodeKey({ level: 'shelf', id: row.shelfId })
            : nodeKey({ level: 'bin', id: row.binId as string });
    const rule = rules.get(key) ?? { mode: row.mode, categories: [] };
    if (row.categoryId && row.categoryCode && row.categoryName && row.categoryStatus) {
      rule.categories.push({
        id: row.categoryId,
        code: row.categoryCode,
        name: row.categoryName,
        status: row.categoryStatus,
      });
    }
    rules.set(key, rule);
  }
  return rules;
};

export const toStorageLocationRule = (
  node: StorageNode,
  rule: StoredRule | undefined,
  effective: EffectiveRule,
): StorageLocationRule => ({
  level: node.level,
  id: node.id,
  code: node.code,
  name: node.name,
  parent: node.parent,
  rule: rule ?? null,
  effective,
});

/** A part stored where the changed rule would no longer allow it. */
export const toStorageRuleMismatch = (
  part: StoredPart & { categoryCode: string },
): StorageRulesPreview['notMatching'][number] => ({
  materialId: part.materialId,
  materialCode: part.materialCode,
  name: part.name,
  categoryCode: part.categoryCode,
  binCode: part.binCode,
});

/** The ranked bins for a part, as GET /storage/putaway-suggestions returns them. */
export const toPutawaySuggestions = (
  query: { warehouseId: string; materialId: string },
  categoryCode: string,
  categoryName: string | undefined,
  bins: PutawaySuggestion[],
): PutawaySuggestions => ({
  warehouseId: query.warehouseId,
  materialId: query.materialId,
  // A code the org cannot name (another org's, since removed) prints as itself.
  category: { code: categoryCode, name: categoryName ?? categoryCode },
  bins,
});
