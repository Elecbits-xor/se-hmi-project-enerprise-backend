import type { z } from 'zod';
import type { containerListSchema, containerSchema } from './containers.schema.js';

/**
 * Container domain types — inferred from the Zod schemas so the type, the runtime shape and the
 * OpenAPI document share one definition.
 */
export type Container = z.infer<typeof containerSchema>;
export type ContainerList = z.infer<typeof containerListSchema>;
