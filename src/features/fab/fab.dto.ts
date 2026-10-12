import type { CreateFabProjectInput } from './fab-schemas/index.js';
import type { ProjectCustomer } from '../projects/project-parties.schema.js';
import type { FabProjectRow } from './fab.repository.js';
import type { FabProject } from './fab.types.js';

/** The fields every arm shares, assembled once. The quote is not part of the project read —
 *  it has its own endpoint. */
const baseFields = (
  row: FabProjectRow,
  gerberFileIds: string[],
  customer: ProjectCustomer,
) => ({
  id: row.id,
  customer,
  name: row.name,
  description: row.description,
  buildType: (row.buildType ?? undefined) as CreateFabProjectInput['buildType'],
  pcbQuantity: row.pcbQuantity,
  gerberFileIds,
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
  gerberFileIds: string[],
  customer: ProjectCustomer,
): FabProject => {
  const base = baseFields(row, gerberFileIds, customer);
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
