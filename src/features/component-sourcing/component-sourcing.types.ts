import type { z } from 'zod';
import type { projectSchema } from './component-sourcing.schema.js';

/**
 * Component-sourcing domain types — inferred from the Zod schema so the type,
 * runtime shape, and OpenAPI docs share one definition.
 *
 * Placeholder feature: a project is not yet persisted (no table). The shape
 * mirrors what a real `projects` row will return so the contract is stable.
 */
export type Project = z.infer<typeof projectSchema>;
