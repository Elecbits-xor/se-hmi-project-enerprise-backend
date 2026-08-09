import type { z } from 'zod';
import type { assemblyProjectSchema } from './assembly.schema.js';

/**
 * Assembly domain types — inferred from the Zod schemas so the type, the runtime
 * shape, and the OpenAPI docs share one definition.
 */
export type AssemblyProject = z.infer<typeof assemblyProjectSchema>;

/** The file IDs linked to a project, one list per file kind. */
export interface LinkedFileIds {
  bomFileIds: string[];
  gerberFileIds: string[];
  pnpFileIds: string[];
}
