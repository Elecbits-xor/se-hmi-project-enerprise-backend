import type {
  IntakeDocumentRow,
  IntakeProjectListRow,
} from './boxbuild.intake.repository.js';
import type {
  IntakeDocument,
  IntakeFile,
  IntakeProject,
  IntakeProjectRow,
} from './boxbuild.intake.schema.js';
import type { BoxBuildRequirementQueryCounts } from './boxbuild.queries.repository.js';
import type { BoxBuildProject } from './boxbuild.schema.js';

/**
 * Row -> response mappers for Elecbits' requirement intake. Pure, no I/O: the progress and the
 * counters are worked out by the caller (they need other rows) and arrive as arguments.
 */

const NO_QUERIES: BoxBuildRequirementQueryCounts = {
  total: 0,
  open: 0,
  answered: 0,
  resolved: 0,
  notes: 0,
};

export const toIntakeProjectRow = (
  row: IntakeProjectListRow,
  progress: { required: number; completed: number },
  queries: BoxBuildRequirementQueryCounts | undefined,
): IntakeProjectRow => ({
  projectId: row.id,
  projectName: row.projectName,
  customer: { id: row.orgId, name: row.customerName },
  phase: row.phase as IntakeProjectRow['phase'],
  engagementMode: (row.engagementMode as IntakeProjectRow['engagementMode']) ?? null,
  boardsCount: row.boardsCount,
  totalUnits: row.totalUnits,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  requirementsSubmittedAt: row.requirementsSubmittedAt?.toISOString() ?? null,
  progress,
  queries: queries ?? NO_QUERIES,
});

/** The customer's own project DTO, with the customer's id and name lifted beside `org`. */
export const toIntakeProject = (project: BoxBuildProject): IntakeProject => ({
  ...project,
  customer: {
    ...project.customer,
    id: project.customer.org.id,
    name: project.customer.org.name,
  },
});

export const toIntakeDocument = (row: IntakeDocumentRow): IntakeDocument => ({
  id: row.id,
  filename: row.filename,
  filetype: row.filetype,
  filesize: row.filesize,
  createdAt: row.createdAt.toISOString(),
});

/** A document with the link the service minted (presigning is I/O, so it arrives as an
 *  argument and the mapper stays pure). */
export const toIntakeFile = (
  row: IntakeDocumentRow,
  downloadUrl: string,
): IntakeFile => ({
  ...toIntakeDocument(row),
  filetype: row.filetype,
  filesize: row.filesize,
  downloadUrl,
});
