import type { z } from 'zod';
import type { bomFileSchema } from './bom.schema.js';

/** BOM file response type — inferred from the Zod schema (single source). */
export type BomFile = z.infer<typeof bomFileSchema>;

/** What the upload endpoint returns for a stored BOM file (details only). */
export interface UploadedBomFile {
  id: string;
  filename: string;
  key: string;
  location: string;
}
