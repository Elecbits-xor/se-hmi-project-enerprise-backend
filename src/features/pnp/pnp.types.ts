import type { z } from 'zod';
import type { pnpFileSchema } from './pnp.schema.js';

/** PNP file response type — inferred from the Zod schema (single source). */
export type PnpFile = z.infer<typeof pnpFileSchema>;

/** What the upload endpoint returns for a stored PNP file (details only). */
export interface UploadedPnpFile {
  id: string;
  filename: string;
  key: string;
  location: string;
}
