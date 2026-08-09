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

/** A real P&P column: its position (index) in the row and its (disambiguated) label. */
export interface PnpColumn {
  index: number;
  name: string;
}

/** One extracted P&P line: detected header -> trimmed cell value (null if empty). */
export type PnpRow = Record<string, string | null>;

/** Outcome of locating the P&P header row. */
export type HeaderRowResult =
  | { success: true; headerRow: number }
  | { success: false; error: string };
