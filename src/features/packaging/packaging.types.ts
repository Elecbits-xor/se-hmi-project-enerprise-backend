import type { z } from 'zod';
import type { packagingListSchema, packagingSchema } from './packaging.schema.js';

/**
 * Packaging domain types — inferred from the Zod schemas, so the type, the runtime shape and the
 * OpenAPI document share one definition.
 */
export type Packaging = z.infer<typeof packagingSchema>;
export type PackagingList = z.infer<typeof packagingListSchema>;
