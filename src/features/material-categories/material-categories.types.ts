import type { z } from 'zod';
import type {
  materialCategoryListSchema,
  materialCategorySchema,
} from './material-categories.schema.js';

/**
 * Response types for material categories, inferred from the Zod schemas so a schema change fails to
 * compile in the DTO rather than drifting from what is documented.
 */
export type MaterialCategory = z.infer<typeof materialCategorySchema>;
export type MaterialCategoryList = z.infer<typeof materialCategoryListSchema>;
