import type { z } from 'zod';
import type { fabProjectSchema } from './fab.schema.js';

/**
 * Fabrication domain types — inferred from the Zod schemas so the type, the runtime
 * shape, and the OpenAPI docs share one definition.
 */

/** A persisted project. A union over the six substrates — narrow with `baseMaterial`. */
export type FabProject = z.infer<typeof fabProjectSchema>;
