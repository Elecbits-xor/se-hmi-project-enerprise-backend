import { isoBrackets } from './iqc.aql.js';
import type { AqlBracket, ChecklistItem } from './iqc.types.js';

export const DEFAULT_IQC_SETTINGS = {
  mgrApproval: true,
};

/**
 * Generated from ISO 2859-1 rather than typed in: general level II, single normal sampling, with
 * the AQLs the plan's note states. See `iqc.aql.ts` for why the hand-typed table had to go.
 */
export const DEFAULT_AQL_BRACKETS: AqlBracket[] = isoBrackets('II', {
  critical: '0.65',
  major: '1.5',
  minor: '1.5',
});

export const DEFAULT_AQL_PLANS = [
  {
    code: 'AQL-GEN-II',
    name: 'General inspection level II',
    standard: 'ISO 2859-1 / ANSI ASQ Z1.4',
    inspectionLevel: 'II' as const,
    version: 1,
    brackets: DEFAULT_AQL_BRACKETS,
    isActive: true,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    notes:
      'Default component plan. AQL 0.65 governs Critical, AQL 1.5 governs Major and Minor.',
  },
];

/*
 * The incoming checklist for loose components, as the quality team defines it.
 *
 * Nine checks that apply to every part, then the measurements that only make sense on one family.
 * `appliesTo` is what keeps a capacitance reading off a resistor's sheet: the bench renders only
 * the rows matching the part in hand, so the general nine stay short.
 *
 * "if applicable" checks carry `isMandatory: false` — a leadless part has no dimensional drawing
 * and a non-moisture-sensitive one has no bag seal, and forcing a verdict on either teaches the
 * inspector to answer checks that do not apply.
 */
export const COMPONENT_CHECKLIST_ITEMS: ChecklistItem[] = [
  {
    id: 'CLI-101',
    name: 'Documentation: PO match, CoC/datasheet present',
    parameterType: 'document_verification',
    severityClass: 'major',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline:
      'Check the paperwork against the PO line, and that a CoC or datasheet came with the lot.',
    acceptanceCriteria: 'Paperwork matches the PO and the CoC or datasheet is present',
    unitOfMeasure: null,
    appliesTo: 'all',
  },
  {
    id: 'CLI-102',
    name: 'Packaging integrity (no damage, correct labeling)',
    parameterType: 'pass_fail',
    severityClass: 'major',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline:
      'Look over the reel, tray or bag for crushing, tears or a wet carton, and read the label.',
    acceptanceCriteria: 'Packaging intact and labelled correctly',
    unitOfMeasure: null,
    appliesTo: 'all',
  },
  {
    id: 'CLI-103',
    name: 'Quantity matches PO / packing slip',
    parameterType: 'numeric_measurement',
    severityClass: 'major',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline: 'Count or weigh-count the lot and compare to the packing slip.',
    acceptanceCriteria: 'Counted quantity matches the PO and packing slip',
    unitOfMeasure: 'pcs',
    appliesTo: 'all',
  },
  {
    id: 'CLI-104',
    name: 'Part number / marking / date code verification',
    parameterType: 'pass_fail',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: true,
    inspectionGuideline:
      'Compare the top marking against the approved MPN, and read the date code.',
    acceptanceCriteria:
      'Marking matches the approved MPN and the date code is within window',
    unitOfMeasure: null,
    appliesTo: 'all',
  },
  {
    id: 'CLI-105',
    name: 'Visual inspection (physical damage, contamination, plating)',
    parameterType: 'pass_fail',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: true,
    inspectionGuideline:
      'Inspect bodies, leads and terminations for damage, residue, corrosion or poor plating.',
    acceptanceCriteria: 'No damage, contamination or plating defects',
    unitOfMeasure: null,
    appliesTo: 'all',
  },
  {
    id: 'CLI-106',
    name: 'Dimensional check (if applicable)',
    parameterType: 'numeric_measurement',
    severityClass: 'major',
    isMandatory: false,
    evidencePhotoRequired: false,
    inspectionGuideline:
      'Where a drawing gives dimensions, measure body size and lead pitch with a calibrated caliper.',
    acceptanceCriteria: 'Within drawing tolerance',
    unitOfMeasure: 'mm',
    appliesTo: 'all',
  },
  {
    id: 'CLI-107',
    name: 'MSD label / humidity indicator / bag seal (if applicable)',
    parameterType: 'pass_fail',
    severityClass: 'critical',
    isMandatory: false,
    evidencePhotoRequired: true,
    inspectionGuideline:
      'On moisture-sensitive parts, check the MSL label, the indicator card colour and the seal.',
    acceptanceCriteria: 'Bag sealed, indicator within limit and MSL label present',
    unitOfMeasure: null,
    appliesTo: 'all',
  },
  {
    id: 'CLI-108',
    name: 'RoHS / compliance documentation present',
    parameterType: 'document_verification',
    severityClass: 'major',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline: 'Confirm a RoHS or REACH declaration covers this part and lot.',
    acceptanceCriteria: 'Compliance documentation present and covers the lot',
    unitOfMeasure: null,
    appliesTo: 'all',
  },
  {
    id: 'CLI-109',
    name: 'Sample defect count vs. Ac/Re per AQL plan',
    parameterType: 'numeric_measurement',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline:
      'Count the defects found in the drawn sample and compare to the accept and reject numbers.',
    acceptanceCriteria: 'Defect count at or below the accept number for the sample size',
    unitOfMeasure: 'defects',
    appliesTo: 'all',
  },
  {
    id: 'CLI-C-RES-01',
    name: 'Resistance value and tolerance measurement',
    parameterType: 'numeric_measurement',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline:
      'Measure resistance across terminals using a calibrated DMM or 4-wire fixture.',
    acceptanceCriteria: 'Measured value within nominal ± tolerance %',
    unitOfMeasure: 'Ω',
    appliesTo: 'resistor',
  },
  {
    id: 'CLI-C-CAP-01',
    name: 'Capacitance value and tolerance measurement',
    parameterType: 'numeric_measurement',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline:
      'Measure capacitance with an LCR meter at standard test frequency (1kHz / 120Hz).',
    acceptanceCriteria: 'Measured value within nominal ± tolerance %',
    unitOfMeasure: 'µF',
    appliesTo: 'capacitor',
  },
];

/*
 * The bare-board checklist. Every row applies to every panel, so none of them carries `appliesTo`.
 */
export const PCB_CHECKLIST_ITEMS: ChecklistItem[] = [
  {
    id: 'CLI-P-01',
    name: 'Dimensional check (length, width, thickness per drawing)',
    parameterType: 'numeric_measurement',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: true,
    inspectionGuideline:
      'Measure length, width and overall thickness with a calibrated vernier caliper.',
    acceptanceCriteria: 'Within drawing tolerance',
    unitOfMeasure: 'mm',
  },
  {
    id: 'CLI-P-02',
    name: 'Board bow and twist within IPC-A-600 limits',
    parameterType: 'numeric_measurement',
    severityClass: 'major',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline:
      'Lay the board on a flat surface and measure the maximum deviation across the diagonal.',
    acceptanceCriteria: 'Within the IPC-A-600 limit for the board thickness',
    unitOfMeasure: '%',
  },
  {
    id: 'CLI-P-03',
    name: 'Solder mask coverage, color, and adhesion - no peeling/flaking',
    parameterType: 'pass_fail',
    severityClass: 'major',
    isMandatory: true,
    evidencePhotoRequired: true,
    inspectionGuideline:
      'Check mask registration over the copper, the colour against the spec, and that it does not lift.',
    acceptanceCriteria: 'Mask covers as drawn, correct colour, no peeling or flaking',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-P-04',
    name: 'Silkscreen legibility and correct part marking/revision',
    parameterType: 'pass_fail',
    severityClass: 'minor',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline:
      'Read the reference designators and the revision against the drawing.',
    acceptanceCriteria: 'Legible, not over pads, correct revision',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-P-05',
    name: 'Hole registration / drill accuracy (no breakout, correct position)',
    parameterType: 'pass_fail',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: true,
    inspectionGuideline:
      'Check annular ring all round and that no drilled hole breaks the pad.',
    acceptanceCriteria: 'No breakout, holes on position, annular ring within limit',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-P-06',
    name: 'Surface finish (HASL/ENIG/OSP etc.) uniform, no discoloration or oxidation',
    parameterType: 'pass_fail',
    severityClass: 'major',
    isMandatory: true,
    evidencePhotoRequired: true,
    inspectionGuideline:
      'Confirm the finish matches the spec and looks even across every pad.',
    acceptanceCriteria: 'Correct finish, uniform, no discoloration or oxidation',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-P-07',
    name: 'Copper trace integrity - no visible scratches, nicks, or exposed copper',
    parameterType: 'pass_fail',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: true,
    inspectionGuideline:
      'Scan the traces under magnification for nicks, scratches or bare copper.',
    acceptanceCriteria: 'No scratches, nicks or exposed copper',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-P-08',
    name: 'Continuity/isolation test (sample) - no shorts or opens',
    parameterType: 'pass_fail',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline:
      'Run the netlist test on the drawn sample, or check the supplier E-test report.',
    acceptanceCriteria: 'No shorts and no opens on the sample',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-P-09',
    name: 'Panel/board edge condition - no delamination, chipping, or burrs',
    parameterType: 'pass_fail',
    severityClass: 'major',
    isMandatory: true,
    evidencePhotoRequired: true,
    inspectionGuideline:
      'Run a finger along the routed edge and look into the laminate layers.',
    acceptanceCriteria: 'Clean edges, no delamination, chipping or burrs',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-P-10',
    name: 'Date code / lot traceability marking present and legible',
    parameterType: 'text_result',
    severityClass: 'minor',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline: 'Find the date code or lot mark on the board and record it.',
    acceptanceCriteria: 'Traceability marking present and legible',
    unitOfMeasure: 'YYWW',
  },
];

export const SOLDER_PASTE_CHECKLIST_ITEMS: ChecklistItem[] = [
  {
    id: 'CLI-117',
    name: 'Certificate of Conformance received and reviewed',
    parameterType: 'document_verification',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline: 'Confirm the CoC covers the received lot number.',
    acceptanceCriteria: 'CoC on file and matches lot',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-118',
    name: 'Alloy composition matches specification',
    parameterType: 'document_verification',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline: 'Compare the declared alloy against the process specification.',
    acceptanceCriteria: 'Alloy matches specification',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-119',
    name: 'Lead-free status',
    parameterType: 'pass_fail',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline: 'Confirm the lot is lead-free where the process requires it.',
    acceptanceCriteria: 'Lead-free confirmed',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-120',
    name: 'Manufacture date',
    parameterType: 'text_result',
    severityClass: 'major',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline: 'Record the manufacture date printed on the container.',
    acceptanceCriteria: 'Manufacture date recorded',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-121',
    name: 'Expiry date and remaining shelf life',
    parameterType: 'numeric_measurement',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline: 'Record remaining shelf life at receipt.',
    acceptanceCriteria: 'At or above the minimum accepted shelf life',
    unitOfMeasure: 'days',
  },
  {
    id: 'CLI-122',
    name: 'Storage or cold-chain condition',
    parameterType: 'pass_fail',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: true,
    inspectionGuideline:
      'Verify the shipment arrived within the required temperature range.',
    acceptanceCriteria: 'Cold chain maintained on arrival',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-123',
    name: 'Packaging seal and leakage',
    parameterType: 'pass_fail',
    severityClass: 'major',
    isMandatory: true,
    evidencePhotoRequired: true,
    inspectionGuideline: 'Inspect every container for a broken seal or leakage.',
    acceptanceCriteria: 'Seal intact, no leakage',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-124',
    name: 'Viscosity result',
    parameterType: 'numeric_measurement',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline: 'Measure viscosity for every container after conditioning.',
    acceptanceCriteria: 'Within the specified viscosity band',
    unitOfMeasure: 'Pa·s',
  },
  {
    id: 'CLI-125',
    name: 'Lot number or container ID',
    parameterType: 'text_result',
    severityClass: 'critical',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline: 'Record the lot number and container ID for traceability.',
    acceptanceCriteria: 'Lot and container ID recorded',
    unitOfMeasure: null,
  },
  {
    id: 'CLI-126',
    name: 'RoHS documentation',
    parameterType: 'document_verification',
    severityClass: 'major',
    isMandatory: true,
    evidencePhotoRequired: false,
    inspectionGuideline: 'Confirm the RoHS declaration covers the lot.',
    acceptanceCriteria: 'Valid RoHS declaration on file',
    unitOfMeasure: null,
  },
];

export const DEFAULT_CHECKLISTS = [
  {
    code: 'CL-COMP',
    name: 'Electronic Component Incoming Inspection Checklist',
    materialKind: 'component' as const,
    inspectionMethod: 'sample_based' as const,
    // Bumped with the content. A published version is immutable by design, so re-cutting the
    // rows under the same number would make "v3" mean two different sheets across orgs.
    version: 4,
    versionCode: 'CL-COMP v4',
    items: COMPONENT_CHECKLIST_ITEMS,
    itemCount: COMPONENT_CHECKLIST_ITEMS.length,
    isActive: true,
  },
  {
    code: 'CL-PCB',
    name: 'Fabricated PCB 100% Inspection Checklist',
    materialKind: 'pcb' as const,
    inspectionMethod: '100_percent' as const,
    version: 3,
    versionCode: 'CL-PCB v3',
    // No severity normalisation any more: the rows are authored in the enum's own casing rather
    // than corrected on the way out, which is what the `as any` here used to be hiding.
    items: PCB_CHECKLIST_ITEMS,
    itemCount: PCB_CHECKLIST_ITEMS.length,
    isActive: true,
  },
  {
    code: 'CL-PASTE',
    name: 'Solder Paste Container Receiving Checklist',
    materialKind: 'solder_paste' as const,
    inspectionMethod: '100_percent' as const,
    version: 2,
    versionCode: 'CL-PASTE v2',
    items: SOLDER_PASTE_CHECKLIST_ITEMS,
    itemCount: SOLDER_PASTE_CHECKLIST_ITEMS.length,
    isActive: true,
  },
];
