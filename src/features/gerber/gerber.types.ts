import type { z } from 'zod';
import type { gerberFileSchema } from './gerber.schema.js';

/** Gerber file response type — inferred from the Zod schema (single source). */
export type GerberFile = z.infer<typeof gerberFileSchema>;

/** What the upload endpoint returns for a stored Gerber file (details only). */
export interface UploadedGerberFile {
  id: string;
  filename: string;
  key: string;
  location: string;
}
