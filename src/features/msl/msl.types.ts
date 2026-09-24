import type { z } from 'zod';
import type { mslLevelListSchema, mslLevelSchema } from './msl.schema.js';

/**
 * MSL domain types — inferred from the Zod schemas, so the type, the runtime shape and the
 * OpenAPI document share one definition.
 */
export type MslLevel = z.infer<typeof mslLevelSchema>;
export type MslLevelList = z.infer<typeof mslLevelListSchema>;
