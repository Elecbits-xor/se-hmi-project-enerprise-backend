import type { ProjectCustomer } from '../projects/project-parties.schema.js';
import type { AssemblyProjectRow } from './assembly.repository.js';
import type { AssemblyProject, LinkedFiles } from './assembly.types.js';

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
  files: LinkedFiles,
  customer: ProjectCustomer,
  acceptedSelectionId: string | null,
): AssemblyProject => ({
  id: row.id,
  customer,
  name: row.name,
  description: row.description,
  buildType: row.buildType,
  assembledPcbDeliveryLeadTime: row.assembledPcbDeliveryLeadTime,
  /*
   * Which forwarded quote the customer accepted, or null. On the PROJECT rather than only on the
   * quotes list because it is read on every tab — the Send RFQ button closes on it — and paying
   * for every vendor's full quote to learn one boolean is what this field replaces.
   */
  acceptedSelectionId,
  /*
   * Both shapes, from one read — the rule fab's DTO already states. The `*FileIds` arrays are
   * what create takes and what older callers still read; the hydrated arrays are what a screen
   * needs to LIST the files, name and size included, without a second trip to the document
   * store. Derived from the same arrays, so the two cannot disagree.
   */
  bomFileIds: files.bomFiles.map((file) => file.id),
  gerberFileIds: files.gerberFiles.map((file) => file.id),
  pnpFileIds: files.pnpFiles.map((file) => file.id),
  bomFiles: files.bomFiles,
  gerberFiles: files.gerberFiles,
  pnpFiles: files.pnpFiles,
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
