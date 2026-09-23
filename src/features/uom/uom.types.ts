import type { z } from 'zod';
import type { uomCountsSchema, uomListSchema, uomSchema } from './uom.schema.js';

/**
 * UOM domain types — inferred from the Zod schemas, so the type, the runtime shape and the
 * OpenAPI document share one definition.
 */
export type Uom = z.infer<typeof uomSchema>;
export type UomCounts = z.infer<typeof uomCountsSchema>;
export type UomList = z.infer<typeof uomListSchema>;
