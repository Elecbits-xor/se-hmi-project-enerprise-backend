import type { ProjectSummaryRow } from './projects.repository.js';
import type { ComponentSourcingSummary, PcbAssemblySummary } from './projects.types.js';

/**
 * Row -> summary mappers for the projects list. Pure, no I/O. One per project type,
 * since each type's row shape (and its summary variant) differs; the `type` tag is the
 * mapper's own kind, not a column. The return type is the type's Zod-inferred variant,
 * so the mapper can't drift from the documented shape.
 */
export const toComponentSourcingSummary = (
  row: ProjectSummaryRow,
): ComponentSourcingSummary => ({
  id: row.id,
  orgId: row.orgId,
  type: 'component_sourcing',
  name: row.name,
  description: row.description,
  createdByMembershipId: row.createdByMembershipId,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toPcbAssemblySummary = (row: ProjectSummaryRow): PcbAssemblySummary => ({
  id: row.id,
  orgId: row.orgId,
  type: 'pcb_assembly',
  name: row.name,
  description: row.description,
  createdByMembershipId: row.createdByMembershipId,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
