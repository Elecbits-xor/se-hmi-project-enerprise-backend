import type {
  BoxBuildEngagementMode,
  BoxBuildLineKind,
} from '../../shared/constants/constants.js';
import { BOXBUILD_SECTIONS, type BoxBuildSectionKey } from './boxbuild-sections/index.js';

/**
 * Which of the eight sections a project is actually buying.
 *
 * A MANUFACTURING project (and every project that has not been asked, whose mode is null) owes
 * all eight. A SOURCING project owes only the sections the customer opened. Everything that used
 * to assume "all eight" — the required-section list, the forward gate's line kinds, the
 * dashboard's stations — asks this module instead, so the two modes cannot drift apart.
 *
 * Pure, no I/O: it reads the two columns off whatever row shape the caller already has.
 */
export interface BoxBuildScopeSource {
  engagementMode: string | null;
  sourcingSections: string[];
}

/** Each section is priced as exactly one quote category. */
export const SECTION_LINE_KINDS: Record<BoxBuildSectionKey, BoxBuildLineKind> = {
  componentProcurement: 'component_procurement',
  pcbFabrication: 'pcb_fabrication',
  pcbAssembly: 'pcb_assembly',
  firmware: 'firmware_programming',
  enclosure: 'enclosure_manufacturing',
  productAssembly: 'product_assembly',
  testingAndValidation: 'testing_validation',
  packagingAndLogistics: 'packaging_logistics',
};

export const engagementModeOf = (project: BoxBuildScopeSource): BoxBuildEngagementMode =>
  project.engagementMode === 'SOURCING' ? 'SOURCING' : 'MANUFACTURING';

export const isSourcingProject = (project: BoxBuildScopeSource): boolean =>
  engagementModeOf(project) === 'SOURCING';

/** The sections in scope, always in the form's own order rather than the order they were opened. */
export const sectionsInScope = (project: BoxBuildScopeSource): BoxBuildSectionKey[] => {
  if (!isSourcingProject(project)) return [...BOXBUILD_SECTIONS];
  const chosen = new Set(project.sourcingSections);
  return BOXBUILD_SECTIONS.filter((section) => chosen.has(section));
};

export const isSectionInScope = (
  project: BoxBuildScopeSource,
  section: BoxBuildSectionKey,
): boolean => sectionsInScope(project).includes(section);

/** The quote categories an offer on this project must price before it can be forwarded. */
export const lineKindsInScope = (project: BoxBuildScopeSource): BoxBuildLineKind[] =>
  sectionsInScope(project).map((section) => SECTION_LINE_KINDS[section]);
