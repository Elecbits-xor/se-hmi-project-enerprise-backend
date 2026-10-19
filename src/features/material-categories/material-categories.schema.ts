import {
  MATERIAL_CATEGORY_CODE_PATTERN,
  MATERIAL_CATEGORY_DESCRIPTION_MAX_LENGTH,
  MATERIAL_CATEGORY_NAME_MAX_LENGTH,
  MATERIAL_CATEGORY_STATUSES,
  MATERIAL_ITEM_TYPES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Request and response schemas for an org's material categories.
 *
 * `code` and `itemType` appear on create only. The code is printed in IPNs and a category's kind
 * decides which materials may use it, so neither changes once rows point at the category;
 * `.strict()` on the update refuses them rather than silently ignoring them.
 */

const codeSchema = z
  .string()
  .trim()
  .regex(
    new RegExp(MATERIAL_CATEGORY_CODE_PATTERN),
    'Use 2 to 4 letters or digits, like Res or PCB',
  );
const nameSchema = z.string().trim().min(1).max(MATERIAL_CATEGORY_NAME_MAX_LENGTH);
const descriptionSchema = z.string().trim().max(MATERIAL_CATEGORY_DESCRIPTION_MAX_LENGTH);

export const createMaterialCategorySchema = z
  .object({
    code: codeSchema,
    name: nameSchema,
    itemType: z.enum(MATERIAL_ITEM_TYPES),
    // Blank is stored as null, so the picker shows no help line rather than an empty one.
    description: descriptionSchema.nullish(),
  })
  .strict()
  .openapi('CreateMaterialCategory');

/**
 * Rename, describe, retire or restore — all the same call. `status` is here because retirement IS
 * an edit: nothing is deleted, so `disabled` is how a category leaves the pickers.
 */
export const updateMaterialCategorySchema = z
  .object({
    name: nameSchema.optional(),
    // Nullable on purpose: `null` clears the description, which `optional()` alone cannot say.
    description: descriptionSchema.nullish(),
    status: z.enum(MATERIAL_CATEGORY_STATUSES).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  })
  .openapi('UpdateMaterialCategory');

/**
 * List the org's categories. No filter means every category, live and retired together, which is
 * what the management tab wants. A PICKER must ask for `?status=active`: a retired category is
 * exactly the one that must not be offered for a new part.
 */
export const listMaterialCategoriesQuerySchema = z.object({
  status: z.enum(MATERIAL_CATEGORY_STATUSES).optional(),
  itemType: z.enum(MATERIAL_ITEM_TYPES).optional(),
  search: z.string().trim().min(1).max(MATERIAL_CATEGORY_NAME_MAX_LENGTH).optional(),
});

export type CreateMaterialCategoryInput = z.infer<typeof createMaterialCategorySchema>;
export type UpdateMaterialCategoryInput = z.infer<typeof updateMaterialCategorySchema>;
export type ListMaterialCategoriesQuery = z.infer<
  typeof listMaterialCategoriesQuerySchema
>;

// --- Responses --------------------------------------------------------------

export const materialCategorySchema = z
  .object({
    id: z.string().uuid(),
    // The segment an IPN prints (`Res` in `EL-Res-0000001`). Never changes.
    code: z.string(),
    name: z.string(),
    itemType: z.enum(MATERIAL_ITEM_TYPES),
    description: z.string().nullable(),
    status: z.enum(MATERIAL_CATEGORY_STATUSES),
    // A shared default: every org sees it, and only the platform team can change it.
    isShared: z.boolean(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('MaterialCategory');

export const materialCategoryListSchema = z
  .object({ categories: z.array(materialCategorySchema) })
  .openapi('MaterialCategoryList');
