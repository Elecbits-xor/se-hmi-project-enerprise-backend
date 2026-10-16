import type { z } from 'zod';
import type {
  fabProjectSchema,
  ownFabProjectSchema,
  projectGerberFileSchema,
} from './fab.schema.js';

/**
 * Fabrication domain types — inferred from the Zod schemas so the type, the runtime
 * shape, and the OpenAPI docs share one definition.
 */

/** A persisted project. A union over the six substrates — narrow with `baseMaterial`. */
export type FabProject = z.infer<typeof fabProjectSchema>;
export type OwnFabProject = z.infer<typeof ownFabProjectSchema>;

/** One gerber archive on a project, with the name and size a screen lists it by. */
export type ProjectGerberFile = z.infer<typeof projectGerberFileSchema>;
