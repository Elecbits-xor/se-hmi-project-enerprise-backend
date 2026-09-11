import type { BoxBuildRequirementFileRow } from './boxbuild.files.repository.js';
import type { BoxBuildProjectFile } from './boxbuild.files.schema.js';

/** A requirement file for the vendor, with the download link the service minted (presigning
 *  is I/O, so it arrives as an argument and the mapper stays pure). */
export const toBoxBuildProjectFile = (
  row: BoxBuildRequirementFileRow,
  projectId: string,
  downloadUrl: string,
): BoxBuildProjectFile => ({
  id: row.id,
  projectId,
  kind: row.kind,
  filename: row.filename,
  filetype: row.filetype,
  filesize: row.filesize,
  createdAt: row.createdAt.toISOString(),
  downloadUrl,
});
