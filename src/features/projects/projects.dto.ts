import type { BoxBuildProjectState } from '../boxbuild/boxbuild.production.service.js';
import type { AllProjectRow, ProjectSummaryRow } from './projects.repository.js';
import type {
  BoxBuildSummary,
  ComponentSourcingSummary,
  PcbAssemblySummary,
  PcbFabricationSummary,
  ProjectSummary,
} from './projects.types.js';

/**
 * Row -> summary mappers for the projects list. Pure, no I/O. One per project type,
 * since each type's row shape (and its summary variant) differs; the `type` tag is the
 * mapper's own kind, not a column. The return type is the type's Zod-inferred variant,
 * so the mapper can't drift from the documented shape.
 */
/** The creator as { id, name }, or null once the membership has been removed (set-null). */
const createdByOf = (row: ProjectSummaryRow) =>
  row.createdByMembershipId
    ? { id: row.createdByMembershipId, name: row.createdByName }
    : null;

export const toComponentSourcingSummary = (
  row: ProjectSummaryRow,
): ComponentSourcingSummary => ({
  id: row.id,
  orgId: row.orgId,
  type: 'component_sourcing',
  name: row.name,
  description: row.description,
  createdByMembership: createdByOf(row),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  originProjectId: row.originProjectId,
  originOrg:
    row.originOrgId && row.originOrgName
      ? { id: row.originOrgId, name: row.originOrgName }
      : null,
});

export const toPcbAssemblySummary = (row: ProjectSummaryRow): PcbAssemblySummary => ({
  id: row.id,
  orgId: row.orgId,
  type: 'pcb_assembly',
  name: row.name,
  description: row.description,
  createdByMembership: createdByOf(row),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  originProjectId: row.originProjectId,
  originOrg:
    row.originOrgId && row.originOrgName
      ? { id: row.originOrgId, name: row.originOrgName }
      : null,
});

export const toPcbFabricationSummary = (
  row: ProjectSummaryRow,
): PcbFabricationSummary => ({
  id: row.id,
  orgId: row.orgId,
  type: 'pcb_fabrication',
  name: row.name,
  description: row.description,
  createdByMembership: createdByOf(row),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  originProjectId: row.originProjectId,
  originOrg:
    row.originOrgId && row.originOrgName
      ? { id: row.originOrgId, name: row.originOrgName }
      : null,
});

/** A box build with no phase facts yet: just created, nothing started. */
export const UNSTARTED_BOXBUILD_STATE: BoxBuildProjectState = {
  dashboardPhase: 'PROJECT_CREATED',
  isProductionLocked: false,
};

export const toBoxBuildSummary = (
  row: ProjectSummaryRow,
  state: BoxBuildProjectState,
): BoxBuildSummary => ({
  id: row.id,
  orgId: row.orgId,
  type: 'boxbuild',
  dashboardPhase: state.dashboardPhase,
  isProductionLocked: state.isProductionLocked,
  name: row.name,
  description: row.description,
  createdByMembership: createdByOf(row),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  originProjectId: row.originProjectId,
  originOrg:
    row.originOrgId && row.originOrgName
      ? { id: row.originOrgId, name: row.originOrgName }
      : null,
});

/**
 * Map a cross-type row (tagged with its kind from the parent) to the matching summary
 * variant. The switch is total over ProjectType — a new kind fails to compile here until
 * it's handled, so the mixed list can't silently drop a type. `boxbuildStates` holds the
 * derived phase and production lock of the page's box build rows; the service reads them in one query.
 */
export const toProjectSummary = (
  row: AllProjectRow,
  boxbuildStates: ReadonlyMap<string, BoxBuildProjectState>,
): ProjectSummary => {
  switch (row.type) {
    case 'component_sourcing':
      return toComponentSourcingSummary(row);
    case 'pcb_assembly':
      return toPcbAssemblySummary(row);
    case 'pcb_fabrication':
      return toPcbFabricationSummary(row);
    case 'boxbuild':
      return toBoxBuildSummary(
        row,
        boxbuildStates.get(row.id) ?? UNSTARTED_BOXBUILD_STATE,
      );
  }
};
