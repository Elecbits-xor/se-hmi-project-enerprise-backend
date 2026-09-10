import { z } from '../../../shared/zod.js';
import {
  fileRefList,
  freeText,
  labelList,
  stageHandledBySchema,
} from './common.schema.js';

/**
 * PCB Assembly (PCBA) — how one populated board is built and inspected.
 *
 * PER BOARD: the process type, IPC class and rejection allowance are properties of a
 * single PCB, so this is filled once for every board in 1..boardsCount.
 */

const filesSchema = z.strictObject({
  pickAndPlace: fileRefList(),
  assemblyDrawing: fileRefList(),
  assemblyStepFile: fileRefList(),
  solderPasteStencil: fileRefList(),
});

const assemblyConfigurationSchema = z.strictObject({
  assemblyProcessType: z.string(),
  ipcClass: z.string(),
  numberOfUnits: z.number().int().min(0),
  doubleSided: z.boolean(),
});

/**
 * On-board programming as a discriminated pair rather than "boolean + optional file", so
 * "programming required with no firmware attached" and "a firmware file on a board that
 * isn't programmed" are both unrepresentable — the discipline fab's `castellatedHoles`
 * uses. Note this is the FACTORY step during assembly; the separate `firmware` section is
 * the firmware itself, which not every board has.
 */
const onBoardProgrammingSchema = z.discriminatedUnion('required', [
  z.strictObject({ required: z.literal(false), programmingFile: fileRefList() }),
  z.strictObject({ required: z.literal(true), programmingFile: fileRefList() }),
]);

const prototypePhaseSchema = z.strictObject({
  required: z.boolean(),
  quantity: z.number().int().min(0),
});

/** Allowance, as a percentage, for boards that fail — quoted separately for the two runs. */
const rejectionRateSchema = z.strictObject({
  protoPercent: z.number().min(0).max(100),
  productionPercent: z.number().min(0).max(100),
});

const postAssemblyTreatmentsSchema = z.strictObject({
  conformalCoating: z.string(),
  underfillRequired: z.boolean(),
});

/**
 * The XOR-style PCBA form, persisted verbatim beside the normalised fields above.
 *
 * It is not redundant: the form has controls the normalised shape has no home for
 * (`smdCountCustom`, `ictRemarks`, the four accordion open/closed flags), and the stage
 * re-hydrates the UI from this snapshot on reopen. Optional, because a section saved
 * before the XOR form existed has none.
 */
const xorSnapshotSchema = z.strictObject({
  sectionsOpen: z.strictObject({
    componentBom: z.boolean(),
    extendedAssembly: z.boolean(),
    testingQuality: z.boolean(),
    packaging: z.boolean(),
  }),
  bomProvidedBy: z.string(),
  vendorList: z.string(),
  // Tri-state on purpose: null is "not answered yet", which is not the same as "no".
  alternatesAcceptable: z.boolean().nullable(),
  alternateSuggestionBy: z.string(),
  substitutionAllowed: z.boolean(),
  compliance: labelList(),
  complianceNote: z.string(),
  auxiliaryFiles: z.strictObject({
    hybridCustomerBom: fileRefList(),
    hybridElecbitsBom: fileRefList(),
    customerComponentList: fileRefList(),
    alternateList: fileRefList(),
    substitutionList: fileRefList(),
    ictSop: fileRefList(),
    ictJig: fileRefList(),
  }),
  assemblyType: z.string(),
  assemblySide: z.string(),
  smdCount: z.string(),
  smdCountCustom: z.string(),
  thCount: z.string(),
  thCountCustom: z.string(),
  bgaComponents: z.boolean(),
  bgaDetails: z.string(),
  finePitch: z.boolean(),
  finePitchDetails: z.string(),
  solderPaste: z.string(),
  solderPasteCustom: z.string(),
  conformalCoatingEnabled: z.boolean(),
  conformalCoatingType: z.string(),
  conformalCoatingCustomType: z.string(),
  conformalCoatingThickness: z.string(),
  aoiOption: z.string(),
  functionalTesting: z.boolean(),
  ictTesting: z.boolean(),
  xrayInspection: z.boolean(),
  ictJigProvider: z.string(),
  ictRemarks: z.string(),
  bgaUnderfill: z.boolean(),
  workmanshipStandard: z.string(),
  customerWorkmanshipSpec: z.string(),
  packagingType: z.string(),
  customPackagingNote: z.string(),
  shippingMethod: z.string(),
  handlingNotes: z.string(),
});

/**
 * No discriminated union here, unlike Component Sourcing. `stageHandledBy` toggles the
 * label on this stage but not its shape — `PCBAssemblyStage.tsx` builds the same field
 * set on both branches — so a union would be two identical arms and a maintenance
 * hazard. The toggle is still lifted to the `handled_by` column, where it is queryable.
 */
export const pcbAssemblySchema = z.strictObject({
  stageHandledBy: stageHandledBySchema,
  files: filesSchema,
  assemblyConfiguration: assemblyConfigurationSchema,
  specialComponentTypes: labelList(),
  onBoardProgramming: onBoardProgrammingSchema,
  inspectionAndTesting: labelList(),
  prototypePhase: prototypePhaseSchema,
  rejectionRate: rejectionRateSchema,
  postAssemblyTreatments: postAssemblyTreatmentsSchema,
  additionalNotes: freeText(),
  xorPcbAssemblySnapshot: xorSnapshotSchema.optional(),
});

export type PcbAssemblyInput = z.infer<typeof pcbAssemblySchema>;
