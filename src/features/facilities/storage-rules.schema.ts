import {
  STORAGE_RULE_LEVELS,
  STORAGE_RULE_MAX_CATEGORIES,
  STORAGE_RULE_MAX_TARGETS,
  STORAGE_RULE_MODES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Request and response schemas for storage category rules: what a zone, aisle, rack, shelf or
 * bin may hold. The response types are `z.infer<>` of these (storage-rules.types.ts).
 */

const locationRefSchema = z.object({
  level: z.enum(STORAGE_RULE_LEVELS),
  id: z.string().uuid(),
});

export const listStorageRulesQuerySchema = z.object({
  warehouseId: z.string().uuid(),
});

/**
 * One request sets one rule on every location named: a single shelf, or forty rows ticked
 * together. `inherit` removes the rule, so the location follows the level above again.
 */
export const setStorageRulesSchema = z
  .object({
    targets: z.array(locationRefSchema).min(1).max(STORAGE_RULE_MAX_TARGETS),
    mode: z.enum(['inherit', ...STORAGE_RULE_MODES]),
    // Ids of material categories (shared or the org's own). Required for `only`, refused otherwise.
    categoryIds: z.array(z.string().uuid()).max(STORAGE_RULE_MAX_CATEGORIES).optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const count = body.categoryIds?.length ?? 0;
    if (body.mode === 'only' && count === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['categoryIds'],
        message: 'Pick at least one category for "only these"',
      });
    }
    if (body.mode !== 'only' && count > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['categoryIds'],
        message: `Categories only go with "only"; "${body.mode}" takes none`,
      });
    }
    const keys = body.targets.map((target) => `${target.level}:${target.id}`);
    if (new Set(keys).size !== keys.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['targets'],
        message: 'A location is named twice',
      });
    }
  });

export type ListStorageRulesQuery = z.infer<typeof listStorageRulesQuerySchema>;
export type SetStorageRulesInput = z.infer<typeof setStorageRulesSchema>;

// --- Responses ----------------------------------------------------------------

const ruleCategorySchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
  // A retired category still listed on a rule keeps its place there; the UI greys it.
  status: z.string(),
});

const storageRuleSchema = z.object({
  mode: z.enum(STORAGE_RULE_MODES),
  categories: z.array(ruleCategorySchema),
});

export const storageLocationRuleSchema = z
  .object({
    level: z.enum(STORAGE_RULE_LEVELS),
    id: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    parent: locationRefSchema.nullable(),
    // The rule set ON this location. Null = it follows the level above.
    rule: storageRuleSchema.nullable(),
    // The rule that applies here, and where it is set. `source: null` = no rule anywhere up the
    // chain, so anything may be stored.
    effective: storageRuleSchema.extend({
      source: locationRefSchema.extend({ code: z.string(), name: z.string() }).nullable(),
    }),
  })
  .openapi('StorageLocationRule');

export const storageRulesListSchema = z
  .object({
    warehouseId: z.string().uuid(),
    locations: z.array(storageLocationRuleSchema),
  })
  .openapi('StorageCategoryRules');

export const setStorageRulesResultSchema = z
  .object({
    // How many locations the request set.
    updated: z.number().int(),
  })
  .openapi('StorageCategoryRulesSetResult');

/**
 * What a change would do to stock already on the shelves, before it is saved. Nothing moves
 * either way: parts that would no longer fit stay put and are listed, so the person deciding
 * sees the cost of the change first.
 */
export const storageRulesPreviewSchema = z
  .object({
    // Bins whose rule the change alters.
    affectedBins: z.number().int(),
    // Distinct parts stored in those bins now.
    partsStored: z.number().int(),
    // Of those, how many the new rule would not allow.
    partsNotMatching: z.number().int(),
    // The first of them, to show by name.
    notMatching: z.array(
      z.object({
        materialId: z.string().uuid(),
        materialCode: z.string(),
        name: z.string(),
        categoryCode: z.string(),
        binCode: z.string(),
      }),
    ),
  })
  .openapi('StorageCategoryRulesPreview');

// --- Putaway suggestions -------------------------------------------------------

export const putawaySuggestionsQuerySchema = z.object({
  warehouseId: z.string().uuid(),
  materialId: z.string().uuid(),
});
export type PutawaySuggestionsQuery = z.infer<typeof putawaySuggestionsQuerySchema>;

/**
 * Where a part should be put away in a warehouse, by the category rules: every storable bin, best
 * first. Nothing is hidden: a bin whose rule excludes the part is listed last, with what it takes,
 * so choosing it is a decision rather than an accident.
 */
export const putawaySuggestionsSchema = z
  .object({
    warehouseId: z.string().uuid(),
    materialId: z.string().uuid(),
    // The part's category: a component's own (Res, Cap…), any other item its family (PCB, MEC…).
    category: z.object({ code: z.string(), name: z.string() }),
    bins: z.array(
      z.object({
        binId: z.string().uuid(),
        binCode: z.string(),
        binName: z.string(),
        // match: the rule names this category; open: no rule, or one taking anything;
        // mismatch: the rule takes only other categories.
        fit: z.enum(['match', 'open', 'mismatch']),
        // Where the deciding rule is set; null when none applies.
        ruleSource: z
          .object({
            level: z.enum(STORAGE_RULE_LEVELS),
            code: z.string(),
            name: z.string(),
          })
          .nullable(),
        // What that rule takes (empty for an open bin).
        ruleCategories: z.array(z.object({ code: z.string(), name: z.string() })),
        // Units of this part already in the bin.
        thisPartQuantity: z.number().int(),
        // A single-item bin already holding another part, which would refuse this one.
        isTakenByOther: z.boolean(),
      }),
    ),
  })
  .openapi('PutawaySuggestions');
