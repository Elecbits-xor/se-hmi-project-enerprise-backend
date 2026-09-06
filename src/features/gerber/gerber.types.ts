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

/**
 * One archive's parse result, as stored in `gerber_files.extracted_gerber` and returned
 * on the file — the parser's payload minus its `success` flag (`pcb_spec`, `dfma_report`,
 * `validation_issues`, `previews`, its `job_id`).
 *
 * Deliberately open: the keys are the parser's, not ours, and re-declaring its nested
 * shape here would be a second source of truth that drifts the moment that service adds a
 * field. Anything reading a specific value narrows it at that point.
 */
export type GerberExtraction = Record<string, unknown>;
