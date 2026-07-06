import type { BomFileRow } from './bom.repository.js';
import type { BomFile, UploadedBomFile } from './bom.types.js';

/**
 * Row -> response DTO mappers for BOM files. Pure functions, no I/O — the one place
 * a bom_files row becomes an API shape. The GET endpoint returns the full file;
 * the upload pipeline returns just the stored-file details.
 */
export const toBomFile = (row: BomFileRow): BomFile => ({
  id: row.id,
  orgId: row.orgId,
  filename: row.filename,
  filetype: row.filetype,
  filelocation: row.filelocation,
  filekey: row.filekey,
  extractedBom: row.extractedBom,
  updatedBom: row.updatedBom,
  createdAt: row.createdAt.toISOString(),
});

export const toUploadedBomFile = (row: BomFileRow): UploadedBomFile => ({
  id: row.id,
  filename: row.filename,
  key: row.filekey,
  location: row.filelocation,
});
