import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import type { StorageRuleMode } from '../../shared/constants/constants.js';
import { materialCategoryCodeOf } from '../material-categories/index.js';
import {
  toPutawaySuggestions,
  toStorageLocationRule,
  toStorageRuleMismatch,
  toStoredRules,
} from './storage-rules.dto.js';
import {
  createStorageRulesRepository,
  type ResolvedTarget,
  type StorageRulesRepository,
} from './storage-rules.repository.js';
import {
  nodeKey,
  resolveEffectiveRules,
  ruleAllows,
  type EffectiveRule,
  type RuleCategory,
  type StoredRule,
} from './storage-rules.resolve.js';
import type {
  ListStorageRulesQuery,
  PutawaySuggestionsQuery,
  SetStorageRulesInput,
} from './storage-rules.schema.js';
import { rankPutawayBins } from './storage-rules.suggest.js';
import type {
  PutawaySuggestions,
  SetStorageRulesResult,
  StorageRulesList,
  StorageRulesPreview,
} from './storage-rules.types.js';

// How many parts a preview names; the counts cover the rest.
const PREVIEW_EXAMPLES = 20;

/**
 * What storage locations may hold. Factory function + DI (no classes); row -> response mapping
 * lives in the DTO module, and which rule governs a location is the pure resolver's answer, so
 * this file is rules + orchestration.
 *
 * The rules it enforces:
 * 1. **Every location named must be this org's.** One missing id fails the whole request rather
 *    than setting the rest: a bulk change half-applied is worse than none.
 * 2. **A rule names only categories the org can see, and only active ones.** A retired category
 *    already on a rule stays there; it cannot be added anew.
 * 3. **A batch is one transaction.** Forty rows ticked together change together.
 * 4. **Nothing moves.** Changing a rule never touches stock; the preview says what would no
 *    longer fit, and it stays where it is.
 */
export const createStorageRulesService = (deps: {
  repo: StorageRulesRepository;
  /** The client the repository was built on, so a batch of rules is written in one transaction. */
  db: DbClient;
  log?: Logger;
}) => {
  const { repo, db, log } = deps;

  /** The rule each location of a warehouse carries, and the one that applies to it. */
  const list = async (
    orgId: string,
    query: ListStorageRulesQuery,
  ): Promise<StorageRulesList> => {
    if (!(await repo.findWarehouse(orgId, query.warehouseId))) {
      throw createError(404, 'Warehouse not found', { code: 'WAREHOUSE_NOT_FOUND' });
    }
    const [nodes, ruleRows] = await Promise.all([
      repo.listWarehouseNodes(orgId, query.warehouseId),
      repo.listRules(orgId, query.warehouseId),
    ]);
    const rules = toStoredRules(ruleRows);
    const effective = resolveEffectiveRules(nodes, rules);
    return {
      warehouseId: query.warehouseId,
      locations: nodes.map((node) =>
        toStorageLocationRule(
          node,
          rules.get(nodeKey(node)),
          effective.get(nodeKey(node)) as EffectiveRule,
        ),
      ),
    };
  };

  /**
   * The request, checked against the org: the locations it names and the categories it lists.
   * Shared by set and preview, so a preview can never show a change the save would refuse.
   */
  const checkedRequest = async (
    orgId: string,
    input: SetStorageRulesInput,
  ): Promise<{
    targets: ResolvedTarget[];
    rule: { mode: StorageRuleMode; categories: RuleCategory[] } | null;
  }> => {
    const targets = await repo.findTargets(orgId, input.targets);
    if (targets.length !== input.targets.length) {
      const found = new Set(targets.map(nodeKey));
      const missing = input.targets.filter((target) => !found.has(nodeKey(target)));
      throw createError(404, 'A storage location was not found', {
        code: 'STORAGE_LOCATION_NOT_FOUND',
        details: { missing },
      });
    }
    if (input.mode === 'inherit') return { targets, rule: null };

    const categoryIds = [...new Set(input.categoryIds ?? [])];
    const categories = await repo.findVisibleCategories(orgId, categoryIds);
    if (categories.length !== categoryIds.length) {
      throw createError(422, 'A category was not found', {
        code: 'STORAGE_RULE_CATEGORY_UNKNOWN',
      });
    }
    const retired = categories.filter((category) => category.status !== 'active');
    if (retired.length > 0) {
      throw createError(
        422,
        `Retired categories cannot be added: ${retired.map((c) => c.code).join(', ')}`,
        { code: 'STORAGE_RULE_CATEGORY_RETIRED' },
      );
    }
    return { targets, rule: { mode: input.mode, categories } };
  };

  /** Set one rule on every location named, or put them back to following the level above. */
  const set = async (
    orgId: string,
    input: SetStorageRulesInput,
    membershipId: string,
  ): Promise<SetStorageRulesResult> => {
    const { targets, rule } = await checkedRequest(orgId, input);
    await db.transaction((tx) =>
      createStorageRulesRepository(tx).replaceRules(
        orgId,
        targets,
        rule && { mode: rule.mode, categoryIds: rule.categories.map((c) => c.id) },
        membershipId,
      ),
    );
    log?.info(
      {
        orgId,
        membershipId,
        mode: input.mode,
        categories: rule?.categories.map((category) => category.code) ?? [],
        targets: targets.length,
        levels: [...new Set(targets.map((target) => target.level))],
      },
      'storage category rules set',
    );
    return { updated: targets.length };
  };

  /**
   * What saving this change would do to stock already stored, without saving it. Every bin whose
   * applicable rule would change is checked against the parts it holds now.
   */
  const preview = async (
    orgId: string,
    input: SetStorageRulesInput,
  ): Promise<StorageRulesPreview> => {
    const { targets, rule } = await checkedRequest(orgId, input);
    const warehouseIds = [...new Set(targets.map((target) => target.warehouseId))];

    const changedBins = new Map<string, EffectiveRule>();
    for (const warehouseId of warehouseIds) {
      const [nodes, ruleRows] = await Promise.all([
        repo.listWarehouseNodes(orgId, warehouseId),
        repo.listRules(orgId, warehouseId),
      ]);
      const before = toStoredRules(ruleRows);
      const after = new Map(before);
      for (const target of targets.filter((t) => t.warehouseId === warehouseId)) {
        if (rule) after.set(nodeKey(target), rule);
        else after.delete(nodeKey(target));
      }
      const was = resolveEffectiveRules(nodes, before);
      const will = resolveEffectiveRules(nodes, after);
      for (const node of nodes) {
        if (node.level !== 'bin') continue;
        const key = nodeKey(node);
        const previous = was.get(key) as EffectiveRule;
        const next = will.get(key) as EffectiveRule;
        if (ruleSignature(previous) !== ruleSignature(next))
          changedBins.set(node.id, next);
      }
    }

    const stored = await repo.listStoredParts(orgId, [...changedBins.keys()]);
    const notMatching = stored
      .map((part) => ({
        ...part,
        categoryCode: materialCategoryCodeOf(part.itemType, part.specs),
      }))
      .filter(
        (part) =>
          !ruleAllows(changedBins.get(part.binId) as EffectiveRule, part.categoryCode),
      );

    return {
      affectedBins: changedBins.size,
      partsStored: new Set(stored.map((part) => part.materialId)).size,
      partsNotMatching: new Set(notMatching.map((part) => part.materialId)).size,
      notMatching: notMatching.slice(0, PREVIEW_EXAMPLES).map(toStorageRuleMismatch),
    };
  };

  /** The rule that applies in each location of a warehouse, keyed by `nodeKey`. */
  const effectiveRules = async (orgId: string, warehouseId: string) => {
    const [nodes, ruleRows] = await Promise.all([
      repo.listWarehouseNodes(orgId, warehouseId),
      repo.listRules(orgId, warehouseId),
    ]);
    return resolveEffectiveRules(nodes, toStoredRules(ruleRows));
  };

  const materialOf = async (orgId: string, materialId: string) => {
    const material = await repo.findMaterial(orgId, materialId);
    if (!material) {
      throw createError(404, 'Inventory item not found', { code: 'MATERIAL_NOT_FOUND' });
    }
    return {
      ...material,
      categoryCode: materialCategoryCodeOf(material.itemType, material.specs),
    };
  };

  /**
   * Where a part should be put away in a warehouse: every storable bin, best first (see
   * `rankPutawayBins`). The person doing the putaway sees why each bin is or is not a fit.
   */
  const suggestPutaway = async (
    orgId: string,
    query: PutawaySuggestionsQuery,
  ): Promise<PutawaySuggestions> => {
    if (!(await repo.findWarehouse(orgId, query.warehouseId))) {
      throw createError(404, 'Warehouse not found', { code: 'WAREHOUSE_NOT_FOUND' });
    }
    const material = await materialOf(orgId, query.materialId);
    const [effective, bins, holdings, categoryName] = await Promise.all([
      effectiveRules(orgId, query.warehouseId),
      repo.listPutawayBins(orgId, query.warehouseId),
      repo.listBinHoldings(orgId, query.warehouseId, material.id),
      repo.findCategoryName(orgId, material.categoryCode),
    ]);
    const ranked = rankPutawayBins(
      bins,
      effective,
      material.categoryCode,
      new Map(holdings.map((row) => [row.binId, row])),
    );
    return toPutawaySuggestions(query, material.categoryCode, categoryName, ranked);
  };

  /**
   * Whether a bin's category rule takes this part. Asked before stock is put away, so a part
   * going where the rule says it does not belong is a choice made knowingly (`allowMismatch`).
   */
  const checkBinTakes = async (
    orgId: string,
    binId: string,
    materialId: string,
  ): Promise<
    | { fits: true }
    | { fits: false; binCode: string; categoryCode: string; takes: string[] }
  > => {
    const bin = await repo.findBin(orgId, binId);
    if (!bin) return { fits: true };
    const material = await materialOf(orgId, materialId);
    const rule = (await effectiveRules(orgId, bin.warehouseId)).get(
      nodeKey({ level: 'bin', id: bin.id }),
    );
    if (!rule || ruleAllows(rule, material.categoryCode)) return { fits: true };
    return {
      fits: false,
      binCode: bin.code,
      categoryCode: material.categoryCode,
      takes: rule.categories.map((category) => category.code),
    };
  };

  return { list, set, preview, suggestPutaway, checkBinTakes };
};

/** Two rules are the same rule when they allow the same things. */
const ruleSignature = (rule: StoredRule): string =>
  rule.mode === 'any'
    ? 'any'
    : `only:${rule.categories
        .map((category) => category.id)
        .sort()
        .join(',')}`;

export type StorageRulesService = ReturnType<typeof createStorageRulesService>;
