import type { FileRef } from './boxbuild-sections/index.js';
import type { BoxBuildProjectRow, BoxBuildSectionRow } from './boxbuild.repository.js';
import type {
  BoxBuildProject,
  BoxBuildProjectBoms,
  BoxBuildSection,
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

/**
 * The three BOM columns, asserted back to the shape Zod validated on write.
 *
 * Shared by the two mappers below rather than written twice: the BOM save returns only
 * these fields and the project returns them among everything else, so one of the two
 * would otherwise drift the day a fourth BOM column appears.
 */
const bomsOf = (row: BoxBuildProjectRow) => ({
  electronicBomFiles: row.electronicBomFiles as FileRef[],
  electroMechanicalBomFile: row.electroMechanicalBomFile as FileRef[],
  customerElectronicBomFiles: row.customerElectronicBomFiles as FileRef[],
});

export const toBoxBuildProject = (row: BoxBuildProjectRow): BoxBuildProject => ({
  id: row.id,
  orgId: row.orgId,
  createdByMembershipId: row.createdByMembershipId,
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
  requirementsSubmittedAt: row.requirementsSubmittedAt?.toISOString() ?? null,
  firmwareBoardIndexes: row.firmwareBoardIndexes,
  ...bomsOf(row),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toBoxBuildProjectBoms = (row: BoxBuildProjectRow): BoxBuildProjectBoms => ({
  projectId: row.id,
  ...bomsOf(row),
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
