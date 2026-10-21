import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  listStorageRulesQuerySchema,
  putawaySuggestionsQuerySchema,
  putawaySuggestionsSchema,
  setStorageRulesResultSchema,
  setStorageRulesSchema,
  storageRulesListSchema,
  storageRulesPreviewSchema,
} from './storage-rules.schema.js';

/**
 * OpenAPI registration for storage category rules. Registered once per portal prefix, because the
 * storage router mounts on both trees.
 */
const PORTALS = ['customer', 'vendor'] as const;

const orgParam = z.object({ orgId: z.string().uuid() });

const commonErrors = {
  401: errorResponse('Not authenticated'),
  403: errorResponse('Not a member of the organization, or missing the permission'),
  default: errorResponse('Unexpected error'),
};

const SET_ERRORS = {
  400: errorResponse(
    'Validation error: no locations, `only` without categories, categories with `inherit` or ' +
      '`any`, or a location named twice',
  ),
  404: errorResponse(
    'A location is not in this org (STORAGE_LOCATION_NOT_FOUND, with `missing`)',
  ),
  422: errorResponse(
    'A category the org cannot see (STORAGE_RULE_CATEGORY_UNKNOWN), or a retired one ' +
      '(STORAGE_RULE_CATEGORY_RETIRED)',
  ),
};

const RULE_MODEL =
  'A rule sits on one zone, aisle, rack, shelf or bin and says which material categories may be ' +
  'stored there (`only`), or that anything may (`any`). A location without a rule follows the ' +
  'nearest one above it, along whichever parent it hangs from (levels can be skipped); none ' +
  'anywhere up the chain means anything. A lower rule replaces the one above, it never adds to it.';

export const registerStorageRulesDocs = (registry: OpenAPIRegistry): void => {
  for (const portal of PORTALS) {
    const base = `/${portal}/orgs/{orgId}/storage/category-rules`;
    const tags = ['Storage locations'];

    registry.registerPath({
      method: 'get',
      path: base,
      tags,
      summary: 'What every location in a warehouse may hold',
      description:
        RULE_MODEL +
        '\n\nEvery location in the warehouse, all five levels, with its own `rule` (null when ' +
        'it follows the level above) and its `effective` rule with the `source` location it ' +
        'comes from. Retired locations are included: stock may still be in them. Needs ' +
        '`storage-rule:view`.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, query: listStorageRulesQuerySchema },
      responses: {
        200: jsonResponse(
          'Rules for every location in the warehouse',
          storageRulesListSchema,
        ),
        400: errorResponse('Missing or invalid `warehouseId`'),
        404: errorResponse('Warehouse not in this org (WAREHOUSE_NOT_FOUND)'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'put',
      path: base,
      tags,
      summary: 'Set what one or more locations may hold',
      description:
        RULE_MODEL +
        '\n\nSets the same rule on every location in `targets`, in one transaction: all of ' +
        'them change, or none does. `mode: inherit` removes the rule, so the location follows ' +
        'the level above again. `categoryIds` are material categories the org can see (shared ' +
        'or its own) and active; a retired one already on a rule stays, but cannot be added. ' +
        'Stock already stored is never moved. Needs `storage-rule:update`.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, body: jsonBody(setStorageRulesSchema) },
      responses: {
        200: jsonResponse('How many locations were set', setStorageRulesResultSchema),
        ...SET_ERRORS,
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${base}/preview`,
      tags,
      summary: 'Preview what a rule change would do to stock already stored',
      description:
        'The same body as the PUT, checked the same way, and nothing saved. Reports how many ' +
        "bins' applicable rule would change, how many distinct parts sit in them now, and how " +
        'many of those the new rule would not allow (the first 20 by name). Those parts are not ' +
        'moved by the change. Needs `storage-rule:update`.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, body: jsonBody(setStorageRulesSchema) },
      responses: {
        200: jsonResponse('What the change would affect', storageRulesPreviewSchema),
        ...SET_ERRORS,
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `/${portal}/orgs/{orgId}/storage/putaway-suggestions`,
      tags,
      summary: 'Where a part should be put away in a warehouse, best bin first',
      description:
        RULE_MODEL +
        '\n\nEvery active storage bin of the warehouse (not receiving, quality-hold or scrap), ' +
        'ranked for this part by its category (a component its own, any other item its family): ' +
        '`match` bins whose rule names the category, then `open` bins (no rule, or one taking ' +
        'anything), then `mismatch` bins whose rule takes only other categories. Within each, a ' +
        'bin already holding this part comes first and a single-item bin holding another part ' +
        'last. Nothing is filtered out: a mismatch is listed with what its rule takes. Needs ' +
        '`stock:view`.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, query: putawaySuggestionsQuerySchema },
      responses: {
        200: jsonResponse('Bins for the part, best first', putawaySuggestionsSchema),
        400: errorResponse('Missing or invalid `warehouseId` or `materialId`'),
        404: errorResponse(
          'Warehouse (WAREHOUSE_NOT_FOUND) or part (MATERIAL_NOT_FOUND) not in this org',
        ),
        ...commonErrors,
      },
    });
  }
};
