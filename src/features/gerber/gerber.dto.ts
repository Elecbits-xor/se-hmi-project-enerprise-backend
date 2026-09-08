import type { GerberFileRow } from './gerber.repository.js';
import type { GerberFile, UploadedGerberFile } from './gerber.types.js';

/**
 * Row -> response DTO mappers for Gerber files. Pure functions, no I/O — the one
 * place a gerber_files row becomes an API shape. The GET endpoint returns the full
 * file; the upload pipeline returns just the stored-file details.
 *
 * `presignedUrl` is a presigned S3 URL the service mints (async I/O) and passes in,
 * so the mapper itself stays pure.
 */
export const toGerberFile = (row: GerberFileRow, presignedUrl: string): GerberFile => ({
  id: row.id,
  orgId: row.orgId,
  filename: row.filename,
  filetype: row.filetype,
  filelocation: row.filelocation,
  filekey: row.filekey,
  presignedUrl,
  extractedGerber: row.extractedGerber,
  createdAt: row.createdAt.toISOString(),
});

export const toUploadedGerberFile = (row: GerberFileRow): UploadedGerberFile => ({
  id: row.id,
  filename: row.filename,
  key: row.filekey,
  location: row.filelocation,
});
