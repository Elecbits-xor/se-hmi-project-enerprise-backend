import type { z } from 'zod';
import type {
  assemblyProjectSchema,
  ownAssemblyProjectSchema,
} from './assembly.schema.js';

/**
 * Assembly domain types — inferred from the Zod schemas so the type, the runtime
 * shape, and the OpenAPI docs share one definition.
 */
export type AssemblyProject = z.infer<typeof assemblyProjectSchema>;
export type OwnAssemblyProject = z.infer<typeof ownAssemblyProjectSchema>;

/** The file IDs linked to a project, one list per file kind. */
/** One attached file as the Summary lists it. Same shape sourcing and fab already return. */
export interface ProjectLinkedFile {
  id: string;
  filename: string;
  filesize: number;
}

/**
 * A project's own files, by kind.
 *
 * Names and sizes, not just ids: the Summary lists the three files a project was created from,
 * and reading the whole document store to learn what they are called is a request it should not
 * have to make. Sourcing (`bomFiles`) and fabrication (`gerberFiles`) already return this; this
 * is the same thing for the type that has all three.
 */
export interface LinkedFiles {
  bomFiles: ProjectLinkedFile[];
  gerberFiles: ProjectLinkedFile[];
  pnpFiles: ProjectLinkedFile[];
}
