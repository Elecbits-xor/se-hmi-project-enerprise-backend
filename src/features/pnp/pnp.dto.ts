import type { PnpFileRow } from './pnp.repository.js';
import type { PnpFile, UploadedPnpFile } from './pnp.types.js';

/**
 * Row -> response DTO mappers for PNP files. Pure functions, no I/O — the one place
 * a pnp_files row becomes an API shape. The GET endpoint returns the full file; the
 * upload pipeline returns just the stored-file details.
 *
 * `presignedUrl` is a presigned S3 URL the service mints (async I/O) and passes in,
 * so the mapper itself stays pure.
 */
export const toPnpFile = (row: PnpFileRow, presignedUrl: string): PnpFile => ({
  id: row.id,
  orgId: row.orgId,
  filename: row.filename,
  filetype: row.filetype,
  filelocation: row.filelocation,
  filekey: row.filekey,
  presignedUrl,
  extractedPnp: row.extractedPnp,
  updatedPnp: row.updatedPnp,
  createdAt: row.createdAt.toISOString(),
});

export const toUploadedPnpFile = (row: PnpFileRow): UploadedPnpFile => ({
  id: row.id,
  filename: row.filename,
  key: row.filekey,
  location: row.filelocation,
});
