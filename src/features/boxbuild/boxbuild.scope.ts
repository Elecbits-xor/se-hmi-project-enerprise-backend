import type {
  BoxBuildEngagementMode,
  BoxBuildLineKind,
} from '../../shared/constants/constants.js';
import {
  BOXBUILD_SECTIONS,
  sectionScope,
  type BoxBuildSectionKey,
} from './boxbuild-sections/index.js';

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

/** One entry of the required-section list, and of `progress.missing`. */
export interface SectionAddress {
  section: BoxBuildSectionKey;
  boardIndex: number | null;
}

/** What the required-section arithmetic reads off a project row. */
export interface BoxBuildProgressSource extends BoxBuildScopeSource {
  boardsCount: number;
  firmwareBoardIndexes: number[];
}

const addressKey = (address: { section: string; boardIndex: number | null }): string =>
  `${address.section}#${address.boardIndex ?? 'project'}`;

/**
 * Every section this project owes before it can be submitted, in the form's own order.
 *
 * For a MANUFACTURING project the arithmetic is `2 × boardsCount + firmwareBoardIndexes.length
 * + 5`, and it is derived here rather than written down anywhere: two of the three board
 * sections are owed for EVERY board, firmware only for the boards the customer opted in, and the
 * remaining five (component sourcing included) once each. A SOURCING project owes the same rows
 * for the sections it opened and nothing for the rest. Every input is server state, which is why
 * the count is computed here and not by the client.
 */
export const requiredSections = (project: BoxBuildProgressSource): SectionAddress[] => {
  const required: SectionAddress[] = [];
  for (const section of sectionsInScope(project)) {
    if (sectionScope(section) === 'project') {
      required.push({ section, boardIndex: null });
      continue;
    }
    // The one section the customer can narrow. Creation selects every board; firmware
    // is owed only for the boards still in that selection.
    const boards =
      section === 'firmware'
        ? project.firmwareBoardIndexes
        : Array.from({ length: project.boardsCount }, (_, i) => i + 1);
    for (const boardIndex of boards) required.push({ section, boardIndex });
  }
  return required;
};

/**
 * How much of the form a project has filled: the required sections, and which of them have no
 * saved row. "Complete" means a row exists — the same rule submit applies — so a saved section
 * outside the project's scope (a draft from before it switched to sourcing) counts for nothing.
 *
 * One function for the customer's section list, the submit check and Elecbits' intake list, so
 * the number a customer sees, the number submit enforces and the number Elecbits reviews against
 * cannot disagree.
 */
export const sectionProgress = (
  project: BoxBuildProgressSource,
  saved: readonly { section: string; boardIndex: number | null }[],
): { required: number; completed: number; missing: SectionAddress[] } => {
  const present = new Set(saved.map(addressKey));
  const required = requiredSections(project);
  const missing = required.filter((address) => !present.has(addressKey(address)));
  return {
    required: required.length,
    completed: required.length - missing.length,
    missing,
  };
};
