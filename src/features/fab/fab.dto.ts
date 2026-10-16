import type { CreateFabProjectInput } from './fab-schemas/index.js';
import type { ProjectCustomer } from '../projects/project-parties.schema.js';
import type { FabProjectRow } from './fab.repository.js';
import type { FabProject, ProjectGerberFile } from './fab.types.js';

/** The fields every arm shares, assembled once. The quote is not part of the project read —
 *  it has its own endpoint. */
const baseFields = (
  row: FabProjectRow,
  gerberFiles: ProjectGerberFile[],
  customer: ProjectCustomer,
  acceptedSelectionId: string | null,
) => ({
  id: row.id,
  customer,
  name: row.name,
  description: row.description,
  buildType: (row.buildType ?? undefined) as CreateFabProjectInput['buildType'],
  pcbQuantity: row.pcbQuantity,
  /*
   * Both shapes, from one read. `gerberFileIds` is what create takes and what older callers
   * still read; `gerberFiles` is what a screen needs to LIST them — name and size — without a
   * second trip to the document store. Derived from the same array so the two cannot disagree.
   */
  gerberFileIds: gerberFiles.map((file) => file.id),
  gerberFiles,
  acceptedSelectionId,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * A fab_projects row -> the API shape.
 *
 * The switch is total over the six substrates: a seventh fails to compile here until it
 * is handled, so a new material can never be returned as a half-mapped object. A single
 * cast couldn't do this — the response type is a union, and only the branch tells the
 * compiler which member is being built.
 */
export const toFabProject = (
  row: FabProjectRow,
  gerberFiles: ProjectGerberFile[],
  customer: ProjectCustomer,
  acceptedSelectionId: string | null,
): FabProject => {
  const base = baseFields(row, gerberFiles, customer, acceptedSelectionId);
  const groups = {
    pcbSpecification: row.pcbSpecification,
    packagingAndHandling: row.packagingAndHandling,
    testingQualityAndIdentification: row.testingQualityAndIdentification,
    electricalAndSurface: row.electricalAndSurface,
    edgeAndMechanical: row.edgeAndMechanical,
    viasAndDrill: row.viasAndDrill,
    orderPreferences: row.orderPreferences,
  };

  switch (row.baseMaterial as FabProject['baseMaterial']) {
    case 'fr4':
      return { ...base, baseMaterial: 'fr4', ...groups } as Extract<
        FabProject,
        { baseMaterial: 'fr4' }
      >;
    case 'aluminum':
      return { ...base, baseMaterial: 'aluminum', ...groups } as Extract<
        FabProject,
        { baseMaterial: 'aluminum' }
      >;
    case 'copper':
      return { ...base, baseMaterial: 'copper', ...groups } as Extract<
        FabProject,
        { baseMaterial: 'copper' }
      >;
    case 'flex':
      return { ...base, baseMaterial: 'flex', ...groups } as Extract<
        FabProject,
        { baseMaterial: 'flex' }
      >;
    case 'rogers':
      return { ...base, baseMaterial: 'rogers', ...groups } as Extract<
        FabProject,
        { baseMaterial: 'rogers' }
      >;
    case 'ptfe_teflon':
      return { ...base, baseMaterial: 'ptfe_teflon', ...groups } as Extract<
        FabProject,
        { baseMaterial: 'ptfe_teflon' }
      >;
  }
};
