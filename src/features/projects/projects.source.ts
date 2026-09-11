import type { DbClient } from "../../db/client.js";
import type { ProjectType } from "../../shared/constants/constants.js";
import { createBoxBuildSource } from "./projects.source.boxbuild.js";
import { createComponentSourcingSource } from "./projects.source.component-sourcing.js";
import { createPcbAssemblySource } from "./projects.source.pcb-assembly.js";
import { createPcbFabricationSource } from "./projects.source.pcb-fabrication.js";
import type { ProjectSource, ProjectSummary } from "./projects.types.js";

/** The summary variant that belongs to project type `T` (its member of the union). */
type SummaryFor<T extends ProjectType> = Extract<ProjectSummary, { type: T }>;

/**
 * Strategy registry: each ProjectType -> how to build its source. Typed as a TOTAL
 * mapped type over ProjectType, and each factory must produce a source for THAT type's
 * variant (`SummaryFor<T>`). So adding a value to PROJECT_TYPES fails to compile until
 * its source is registered — and it can't be registered with the wrong type's shape.
 *
 * This is the ONE place to extend when a new project type lands: add its source file
 * (a repo query + a DTO mapper) and one entry below. The list service is closed to
 * modification — it resolves a source by type and calls it.
 */
const SOURCE_FACTORIES: {
  [T in ProjectType]: (db: DbClient) => ProjectSource<SummaryFor<T>>;
} = {
  component_sourcing: createComponentSourcingSource,
  pcb_assembly: createPcbAssemblySource,
  pcb_fabrication: createPcbFabricationSource,
  boxbuild: createBoxBuildSource,
};

/** Instantiate every registered source with the request-scoped db. */
export const buildProjectSources = (
  db: DbClient,
): Record<ProjectType, ProjectSource> => {
  const entries = Object.entries(SOURCE_FACTORIES) as [
    ProjectType,
    (db: DbClient) => ProjectSource,
  ][];
  return Object.fromEntries(
    entries.map(([type, make]) => [type, make(db)]),
  ) as Record<ProjectType, ProjectSource>;
};
