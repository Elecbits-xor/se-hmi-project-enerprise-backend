import type { FileRef } from './common.schema.js';
import type { BoxBuildSectionKey } from './index.js';

/**
 * The file slots of each section that a customer may fill without the form: a checklist card's
 * upload button, or an answer to a question Elecbits raised about a missing file. Both name the
 * slot by a dotted path into the section payload, and both land the file exactly where the stage
 * form would have written it, so the form, the checklist and every vendor read agree afterwards.
 *
 * Pure — no I/O. It edits a COPY of a stored payload; the caller still runs the result through
 * the section's own Zod schema and the ownership check before saving it, exactly as a form save.
 *
 * A path is only ever matched, whole, against the list below — never walked as the client sent
 * it. That is what keeps `__proto__.x`, `files.constructor` or `bomSets.7.x` from reaching the
 * payload: a string that is not literally on the list is refused before anything is touched.
 */

/** Where in the payload a slot's list lives. */
type Container = 'root' | 'files' | 'bomSet' | 'labeling';

interface FilePathRule {
  container: Container;
  key: string;
  /**
   * The slot holds one file, so an attach REPLACES it rather than appending. The Gerber package
   * is one archive per board (a second would be a second board) and the boot verification
   * script is one script.
   */
  single?: boolean;
  /**
   * A second place the same files are written, because the stage form writes both and readers
   * use either: the fabrication stage posts the Gerber as `fileData` as well as in
   * `files.gerberFiles` (see `gerberFilesFrom`), and the stack-up as `pcbConfig.stackUpFiles`
   * as well as `files.pcbStackUpDocument`.
   */
  mirror?: 'fileData' | 'stackUpFiles';
  /**
   * Component Sourcing only: the `stageHandledBy` arm whose schema declares the key. HYBRID
   * splits the alternates list per BOM half and the other two arms keep one list, so a path from
   * the wrong arm is refused here with a reason rather than by the strict schema with a puzzle.
   */
  arm?: 'single_bom' | 'hybrid';
}

const CONTAINER_PREFIX: Record<Container, string> = {
  root: '',
  files: 'files.',
  // Always the FIRST set: a checklist has one card per slot, not one per BOM set, and the
  // first set is the one every board shares until the customer adds a board-specific one.
  bomSet: 'bomSets.0.',
  labeling: 'labeling.',
};

const files = (key: string, extra: Omit<FilePathRule, 'container' | 'key'> = {}) =>
  ({ container: 'files', key, ...extra }) satisfies FilePathRule;

const RULES: Record<BoxBuildSectionKey, readonly FilePathRule[]> = {
  componentProcurement: [
    { container: 'bomSet', key: 'electronicBomFiles' },
    { container: 'bomSet', key: 'electroMechanicalBomFile' },
    { container: 'bomSet', key: 'customerElectronicBomFiles' },
    { container: 'root', key: 'alternateSuggestionBomFiles', arm: 'single_bom' },
    {
      container: 'root',
      key: 'alternateSuggestionBomFilesForElecbitsBom',
      arm: 'hybrid',
    },
    {
      container: 'root',
      key: 'alternateSuggestionBomFilesForCustomerBom',
      arm: 'hybrid',
    },
  ],
  pcbFabrication: [
    files('gerberFiles', { single: true, mirror: 'fileData' }),
    files('pcbStackUpDocument', { mirror: 'stackUpFiles' }),
    files('drillFiles'),
    files('panelArrayFile'),
    files('stepFile3D'),
    files('impedanceRequirements'),
  ],
  pcbAssembly: [
    files('pickAndPlace'),
    files('assemblyDrawing'),
    files('assemblyStepFile'),
    files('solderPasteStencil'),
  ],
  firmware: [
    files('firmwareBinary'),
    files('programmingSop'),
    files('fctTestScript'),
    files('bootVerificationScript', { single: true }),
  ],
  enclosure: [
    files('cadFile'),
    files('manufacturingDrawings'),
    files('referenceImages'),
    files('logoPlacementFile'),
    { container: 'labeling', key: 'brandingArtwork' },
  ],
  productAssembly: [files('assemblySop'), files('explodedView'), files('wiringDiagram')],
  testingAndValidation: [
    files('testPlan'),
    files('testFixtureDesign'),
    files('passFailCriteria'),
  ],
  // The one stage with no `files` group: its single attachment sits at the top level.
  packagingAndLogistics: [{ container: 'root', key: 'packagingArtwork' }],
};

const pathOf = (rule: FilePathRule): string =>
  CONTAINER_PREFIX[rule.container] + rule.key;

// Maps, not object lookups: `RULES_BY_PATH[section]['constructor']` on a plain object would
// answer with Object.prototype's own member instead of "no such path".
const RULES_BY_PATH = new Map(
  (Object.keys(RULES) as BoxBuildSectionKey[]).map((section) => [
    section,
    new Map(RULES[section].map((rule) => [pathOf(rule), rule])),
  ]),
);

const ruleFor = (section: BoxBuildSectionKey, path: string): FilePathRule | undefined =>
  RULES_BY_PATH.get(section)?.get(path);

/** Every whitelisted file path of a section, in the form's order — quoted back in a 400. */
export const sectionFilePaths = (section: BoxBuildSectionKey): string[] =>
  RULES[section].map(pathOf);

export const isSectionFilePath = (section: BoxBuildSectionKey, path: string): boolean =>
  ruleFor(section, path) !== undefined;

/**
 * What an edit produced: the new payload and whether it differs from the stored one (an attach
 * of files already there, or a remove of one that is not, changes nothing and need not bump the
 * section's version), or why this payload cannot take the edit.
 */
export type SectionFileEdit =
  | { ok: true; data: Record<string, unknown>; changed: boolean }
  | { ok: false; reason: string };

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const documentIdOf = (value: unknown): unknown =>
  isObject(value) ? value.documentId : undefined;

const listAt = (container: Json, key: string): unknown[] => {
  const value = container[key];
  return Array.isArray(value) ? value : [];
};

/** `existing` plus each of `incoming` whose document is not already in it, in order. The same
 *  file attached twice is one file in the slot, as `referencedDocumentIds` already treats it. */
const appendDeduped = (existing: unknown[], incoming: readonly FileRef[]): unknown[] => {
  const seen = new Set(existing.map(documentIdOf));
  const out = [...existing];
  for (const ref of incoming) {
    if (seen.has(ref.documentId)) continue;
    seen.add(ref.documentId);
    out.push(ref);
  }
  return out;
};

/**
 * The object a rule's key lives in, creating it on an attach where creating it is harmless:
 * an absent `files` group, or an absent first BOM set (three empty lists, the shape the schema
 * defaults a blank set to). `labeling` is never created — it carries a required `logoMarking`
 * this edit has no value for — so an enclosure saved without it cannot take branding artwork
 * until the form has been saved with labeling.
 */
const containerOf = (root: Json, container: Container, create: boolean): Json | null => {
  switch (container) {
    case 'root':
      return root;
    case 'files': {
      if (isObject(root.files)) return root.files;
      if (!create) return null;
      root.files = {};
      return root.files as Json;
    }
    case 'bomSet': {
      if (!Array.isArray(root.bomSets)) {
        if (!create) return null;
        root.bomSets = [];
      }
      const sets = root.bomSets as unknown[];
      if (sets.length === 0) {
        if (!create) return null;
        sets.push({
          electronicBomFiles: [],
          electroMechanicalBomFile: [],
          customerElectronicBomFiles: [],
        });
      }
      return isObject(sets[0]) ? sets[0] : null;
    }
    case 'labeling':
      return isObject(root.labeling) ? root.labeling : null;
  }
};

/** A deep copy of a stored payload to edit, or null when it is not an object at all. */
const copyOf = (data: unknown): Json | null =>
  isObject(data) ? (structuredClone(data) as Json) : null;

const unknownPath = (section: BoxBuildSectionKey, path: string): SectionFileEdit => ({
  ok: false,
  reason: `"${path}" is not a file slot of ${section}. Use one of: ${sectionFilePaths(section).join(', ')}`,
});

/**
 * Add `incoming` to the slot at `path`, and to its mirror. Appends, skipping documents already
 * there; a single-file slot is replaced instead and takes exactly one file.
 */
export const attachFilesAtPath = (
  section: BoxBuildSectionKey,
  data: unknown,
  path: string,
  incoming: readonly FileRef[],
): SectionFileEdit => {
  const rule = ruleFor(section, path);
  if (!rule) return unknownPath(section, path);
  if (rule.single && incoming.length !== 1) {
    return { ok: false, reason: `"${path}" holds a single file; send exactly one` };
  }

  const root = copyOf(data);
  if (!root)
    return { ok: false, reason: `The saved ${section} payload is not an object` };

  if (rule.arm) {
    const isHybrid = root.stageHandledBy === 'HYBRID';
    if ((rule.arm === 'hybrid') !== isHybrid) {
      return {
        ok: false,
        reason: isHybrid
          ? `"${path}" does not exist on a HYBRID component sourcing form; use the ForElecbitsBom / ForCustomerBom lists`
          : `"${path}" exists only when component sourcing is HYBRID`,
      };
    }
  }

  const container = containerOf(root, rule.container, true);
  if (!container) {
    return {
      ok: false,
      reason: `"${path}" needs the ${section} form's ${rule.container} details saved first`,
    };
  }

  const next = rule.single
    ? [incoming[0]]
    : appendDeduped(listAt(container, rule.key), incoming);
  container[rule.key] = next;

  if (rule.mirror === 'fileData') {
    root.fileData = next[0];
  }
  if (rule.mirror === 'stackUpFiles' && isObject(root.pcbConfig)) {
    root.pcbConfig.stackUpFiles = appendDeduped(
      listAt(root.pcbConfig, 'stackUpFiles'),
      incoming,
    );
  }

  return { ok: true, data: root, changed: JSON.stringify(root) !== JSON.stringify(data) };
};

/**
 * Take one document out of the slot at `path`, and out of its mirror. Removing a document that
 * is not there is not an error — the slot already reads the way the caller wants it to.
 */
export const removeFileAtPath = (
  section: BoxBuildSectionKey,
  data: unknown,
  path: string,
  documentId: string,
): SectionFileEdit => {
  const rule = ruleFor(section, path);
  if (!rule) return unknownPath(section, path);

  const root = copyOf(data);
  if (!root)
    return { ok: false, reason: `The saved ${section} payload is not an object` };

  const keep = (value: unknown): boolean => documentIdOf(value) !== documentId;

  const container = containerOf(root, rule.container, false);
  if (container && Array.isArray(container[rule.key])) {
    container[rule.key] = listAt(container, rule.key).filter(keep);
  }

  if (rule.mirror === 'fileData' && documentIdOf(root.fileData) === documentId) {
    delete root.fileData;
  }
  if (
    rule.mirror === 'stackUpFiles' &&
    isObject(root.pcbConfig) &&
    Array.isArray(root.pcbConfig.stackUpFiles)
  ) {
    root.pcbConfig.stackUpFiles = listAt(root.pcbConfig, 'stackUpFiles').filter(keep);
  }

  return { ok: true, data: root, changed: JSON.stringify(root) !== JSON.stringify(data) };
};
