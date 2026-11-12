import type {
  BoxBuildRequirementFileListRow,
  BoxBuildRequirementFileRow,
} from './boxbuild.files.repository.js';
import type {
  BoxBuildProjectFile,
  BoxBuildRequirementFile,
  BoxBuildRequirementFilePlacement,
} from './boxbuild.files.schema.js';

/** A requirement file for the vendor, with the download link the service minted (presigning
 *  is I/O, so it arrives as an argument and the mapper stays pure). */
export const toBoxBuildProjectFile = (
  row: BoxBuildRequirementFileRow,
  projectId: string,
  downloadUrl: string,
): BoxBuildProjectFile => ({
  id: row.id,
  projectId,
  filename: row.filename,
  filetype: row.filetype,
  filesize: row.filesize,
  createdAt: row.createdAt.toISOString(),
  downloadUrl,
});

/** Where a section row puts its files. The key is validated on every save, as in `toBoxBuildSection`. */
export const toBoxBuildRequirementFilePlacement = (row: {
  section: string;
  boardIndex: number | null;
}): BoxBuildRequirementFilePlacement => ({
  section: row.section as BoxBuildRequirementFilePlacement['section'],
  boardIndex: row.boardIndex,
});

/** A listed requirement file. Its placements come from the sections, which the service reads. */
export const toBoxBuildRequirementFile = (
  row: BoxBuildRequirementFileListRow,
  placements: BoxBuildRequirementFilePlacement[],
): BoxBuildRequirementFile => ({
  documentId: row.id,
  filename: row.filename,
  filetype: row.filetype,
  filesize: row.filesize,
  uploadedAt: row.createdAt.toISOString(),
  uploadedBy: row.uploaderName ? { name: row.uploaderName } : null,
  placements,
});
