import type { ProjectCustomer } from '../projects/project-parties.schema.js';
import type { AssemblyProjectRow } from './assembly.repository.js';
import type { AssemblyProject, LinkedFileIds } from './assembly.types.js';

/**
 * Row -> response DTO mappers for assembly projects. Pure functions, no I/O — the
 * one place an assembly_projects row becomes the API shape, so the service stays
 * about rules and orchestration (the return type is the Zod-inferred DTO, so a
 * schema change breaks compilation here until the mapper is updated).
 *
 * The jsonb columns come back as `unknown` from the driver; they were validated by
 * Zod on write, so we assert them back to the documented shape. The two text
 * columns are likewise narrowed — their value sets are enforced at the boundary
 * rather than by a pg enum, pending the open questions in docs/12 §12.1–2.
 */
export const toAssemblyProject = (
  row: AssemblyProjectRow,
  files: LinkedFileIds,
  customer: ProjectCustomer,
): AssemblyProject => ({
  id: row.id,
  customer,
  name: row.name,
  description: row.description,
  buildType: row.buildType,
  assembledPcbDeliveryLeadTime: row.assembledPcbDeliveryLeadTime,
  bomFileIds: files.bomFileIds,
  gerberFileIds: files.gerberFileIds,
  pnpFileIds: files.pnpFileIds,
  componentAndBomDetails:
    row.componentAndBomDetails as AssemblyProject['componentAndBomDetails'],
  assemblyConfiguration:
    row.assemblyConfiguration as AssemblyProject['assemblyConfiguration'],
  testingQualityAndInspection:
    row.testingQualityAndInspection as AssemblyProject['testingQualityAndInspection'],
  packagingAndLogistics:
    row.packagingAndLogistics as AssemblyProject['packagingAndLogistics'],
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
