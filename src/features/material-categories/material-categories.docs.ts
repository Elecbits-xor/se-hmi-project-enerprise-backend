import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  createMaterialCategorySchema,
  listMaterialCategoriesQuerySchema,
  materialCategoryListSchema,
  materialCategorySchema,
  updateMaterialCategorySchema,
} from './material-categories.schema.js';

/**
 * OpenAPI registration for an org's material categories — the same three operations on the
 * customer and the vendor trees, which mount one router.
 */

const tags = ['Material categories'];
const security = [{ bearerAuth: [] }];

const orgParam = z.object({ orgId: z.string().uuid() });
const orgIdParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });

const common = {
  400: errorResponse('Invalid id or body'),
  401: errorResponse('Not authenticated'),
  403: errorResponse('No permission for this action'),
  default: errorResponse('Unexpected error'),
};
const taken = {
  409: errorResponse('MATERIAL_CATEGORY_CODE_TAKEN or MATERIAL_CATEGORY_NAME_TAKEN'),
};
const missing = { 404: errorResponse('MATERIAL_CATEGORY_NOT_FOUND') };

const WHAT_IT_IS =
  '**What an organization files its materials under** (Resistor, Capacitor, PCB…), and what ' +
  'distributor categories and storage rules map to.\n\n' +
  'Two kinds of category: the **shared defaults** every org sees (`isShared: true`, managed by ' +
  "the platform team, read-only here) and the organization's **own** categories, added for " +
  'things it makes itself.\n\n' +
  '`code` is the segment an IPN prints (`Res` in `EL-Res-0000001`), so it never changes once ' +
  'created. Codes and names are unique ignoring case, and an organization cannot reuse a shared ' +
  'code or name.';

const registerTree = (registry: OpenAPIRegistry, portal: 'customer' | 'vendor'): void => {
  const base = `/${portal}/orgs/{orgId}/material-categories`;

  registry.registerPath({
    method: 'get',
    path: base,
    tags,
    summary: "List the organization's material categories",
    description:
      `${WHAT_IT_IS}\n\nSorted by name, with the fallback category \`Oth\` last. **Omit ` +
      '`status` to get every category**, live and retired. A picker must ask for ' +
      '`?status=active`, because a retired category must not be offered for a new part.',
    security,
    request: { params: orgParam, query: listMaterialCategoriesQuerySchema },
    responses: {
      200: jsonResponse('The categories', materialCategoryListSchema),
      ...common,
    },
  });

  registry.registerPath({
    method: 'post',
    path: base,
    tags,
    summary: 'Add a material category',
    description:
      "Adds one of the organization's own categories. `code` is 2 to 4 letters or digits and " +
      'is frozen after this call; it may not repeat a shared code (**409**). `itemType` decides ' +
      'which materials may use the category and cannot be changed later either.',
    security,
    request: { params: orgParam, body: jsonBody(createMaterialCategorySchema) },
    responses: {
      201: jsonResponse('The new category', materialCategorySchema),
      ...common,
      ...taken,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${base}/{id}`,
    tags,
    summary: 'Rename, describe, retire or restore a material category',
    description:
      'Send `name`, `description` (`null` or blank clears it) or `status`. Nothing is ' +
      'deleted: `{ "status": "disabled" }` only stops new parts from choosing the category, and ' +
      '`"active"` brings it back.\n\nOnly the organization\'s own categories can be changed: ' +
      'a shared default answers **403** `MATERIAL_CATEGORY_SHARED_READ_ONLY`. `code` and ' +
      '`itemType` cannot be changed.',
    security,
    request: { params: orgIdParam, body: jsonBody(updateMaterialCategorySchema) },
    responses: {
      200: jsonResponse('The updated category', materialCategorySchema),
      ...common,
      ...missing,
      ...taken,
      403: errorResponse('MATERIAL_CATEGORY_SHARED_READ_ONLY, or no permission'),
    },
  });
};

export const registerMaterialCategoriesDocs = (registry: OpenAPIRegistry): void => {
  registerTree(registry, 'customer');
  registerTree(registry, 'vendor');
};
