import type { BoxBuildProjectState } from '../boxbuild/boxbuild.production.service.js';
import { DEFAULT_BOM_TYPE } from '../../shared/constants/constants.js';
import type {
  AdminProjectRow,
  AllProjectRow,
  ProjectSummaryRow,
} from './projects.repository.js';
import type {
  AdminProject,
  BoxBuildSummary,
  SourcingSummary,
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

/**
 * The ORIGIN project's creator, for a copy — the customer member who started the project this
 * one was copied from. Null for anything that is not a copy (and for every org but the copy's
 * owner), on the same terms as `originOrg`.
 */
const originCreatedByOf = (row: ProjectSummaryRow) =>
  row.originCreatedByMembershipId
    ? { id: row.originCreatedByMembershipId, name: row.originCreatedByName }
    : null;

export const toSourcingSummary = (row: ProjectSummaryRow): SourcingSummary => ({
  id: row.id,
  orgId: row.orgId,
  type: 'component_sourcing',
  // The `??` is unreachable for a real row — every sourcing query selects the column and it
  // is NOT NULL. It is here only because the shared row type makes the field optional.
  bomType: row.bomType ?? DEFAULT_BOM_TYPE,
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
  originCreatedByMembership: originCreatedByOf(row),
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
  originCreatedByMembership: originCreatedByOf(row),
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
  originCreatedByMembership: originCreatedByOf(row),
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
  originCreatedByMembership: originCreatedByOf(row),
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
      return toSourcingSummary(row);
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

/**
 * One admin-console row.
 *
 * Dates are serialised here rather than in the service, like every other mapper in this module,
 * so a schema change fails to compile until this is updated and the response cannot drift from
 * what is documented.
 */
export const toAdminProject = (row: AdminProjectRow): AdminProject => ({
  id: row.id,
  orgId: row.orgId,
  type: row.type,
  name: row.name,
  description: row.description,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  ownerOrgName: row.ownerOrgName,
  createdByName: row.createdByName,
  relation: row.relation,
  copyProjectId: row.copyProjectId,
  originProjectId: row.originProjectId,
  originOrgName: row.originOrgName,
  source: row.source,
});
