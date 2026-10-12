import type { BoxBuildDashboardPhase } from '../../shared/constants/constants.js';
import type { BomSet } from './boxbuild-sections/index.js';
import type { ProjectCustomer } from '../projects/project-parties.schema.js';
import type {
  BoxBuildEffectiveSectionRow,
  BoxBuildProjectRow,
  BoxBuildSectionRow,
  SavedVendorSpec,
} from './boxbuild.repository.js';
import type {
  BoxBuildProject,
  BoxBuildSection,
  BoxBuildSectionDetail,
  BoxBuildVendorSpecSaveResult,
} from './boxbuild.schema.js';

/**
 * Row -> response DTO mappers for box build. Pure functions, no I/O — the one place a
 * `boxbuild_projects` or `boxbuild_sections` row becomes the API shape, so the service
 * stays about rules and orchestration. Each return type is the Zod-inferred DTO, so a
 * schema change breaks compilation here until the mapper is updated.
 *
 * The jsonb and text columns come back loosely typed from the driver; they were validated
 * by Zod on write, so they are asserted back to the documented shape here — the same
 * narrowing assembly.dto.ts does, and for the same reason: the value sets are enforced at
 * the boundary rather than by a pg enum, so a new one costs no migration.
 */

/** `dashboardPhase` and `isProductionLocked` are derived by the caller from facts the row
 *  alone does not hold. */
export const toBoxBuildProject = (
  row: BoxBuildProjectRow,
  dashboardPhase: BoxBuildDashboardPhase,
  isProductionLocked: boolean,
  customer: ProjectCustomer,
): BoxBuildProject => ({
  id: row.id,
  customer,
  projectName: row.projectName,
  boardsCount: row.boardsCount,
  totalUnits: row.totalUnits,
  description: row.description,
  industry: row.industry,
  production: row.production as BoxBuildProject['production'],
  preferredPaymentTerms: row.preferredPaymentTerms,
  estimatedTimeline: row.estimatedTimeline,
  referenceLinks: row.referenceLinks,
  contactPerson: row.contactPerson,
  phone: row.phone,
  email: row.email,
  // `nda_required` is a jsonb column holding a bare boolean (see projects.ts), so it
  // arrives as `unknown` and is coerced rather than asserted — an older row could hold
  // the string 'false', which asserting would pass straight through as truthy.
  ndaRequired: row.ndaRequired === true,
  phase: row.phase as BoxBuildProject['phase'],
  dashboardPhase,
  isProductionLocked,
  requirementsSubmittedAt: row.requirementsSubmittedAt?.toISOString() ?? null,
  firmwareBoardIndexes: row.firmwareBoardIndexes,
  engagementMode: (row.engagementMode as BoxBuildProject['engagementMode']) ?? null,
  sourcingSections: row.sourcingSections as BoxBuildProject['sourcingSections'],
  bomSets: row.bomSets as BomSet[],
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toBoxBuildSection = (row: BoxBuildSectionRow): BoxBuildSection => ({
  id: row.id,
  projectId: row.projectId,
  section: row.section as BoxBuildSection['section'],
  boardIndex: row.boardIndex,
  handledBy: row.handledBy as BoxBuildSection['handledBy'],
  status: row.status as BoxBuildSection['status'],
  version: row.version,
  data: row.data,
  updatedByMembershipId: row.updatedByMembershipId,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * The customer's section detail: the row plus where its payload came from. `vendorOrgId` is the
 * vendor that has committed to the project, or null when none has — it is the CALLER's answer to
 * "whose spec is this", since the row alone cannot say whether its copy belongs to a committed
 * vendor or merely to some vendor.
 */
export const toBoxBuildSectionDetail = (
  row: BoxBuildEffectiveSectionRow | BoxBuildSectionRow,
  vendorOrgId: string | null,
): BoxBuildSectionDetail => {
  const fromCopy = 'hasOwnCopy' in row && row.hasOwnCopy;
  return {
    ...toBoxBuildSection(row),
    specSource: fromCopy ? 'vendor_copy' : 'original',
    specVendorOrgId: fromCopy ? vendorOrgId : null,
  };
};

export const toBoxBuildVendorSpecSaveResult = (
  target: Pick<BoxBuildSection, 'projectId' | 'section' | 'boardIndex'> & {
    vendorOrgId: string;
  },
  saved: SavedVendorSpec,
): BoxBuildVendorSpecSaveResult => ({
  projectId: target.projectId,
  section: target.section,
  boardIndex: target.boardIndex,
  vendorOrgId: target.vendorOrgId,
  originalVersion: saved.originalVersion,
  version: saved.version,
  forwardWithdrawn: saved.forwardWithdrawn,
});
