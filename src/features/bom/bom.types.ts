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

/** A real BOM column: its position (index) in the row and its (disambiguated) label. */
export interface BomColumn {
  index: number;
  name: string;
}

/** One extracted BOM line: detected header -> trimmed cell value (null if empty). */
export type BomRow = Record<string, string | null>;

/** Outcome of locating the BOM header row. */
export type HeaderRowResult =
  | { success: true; headerRow: number }
  | { success: false; error: string };
