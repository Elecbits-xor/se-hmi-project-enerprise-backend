import { z } from '../../../shared/zod.js';
import {
  fileRefList,
  fileRefSchema,
  freeText,
  labelList,
  stageHandledBySchema,
} from './common.schema.js';

/**
 * PCB Fabrication — how one bare board is manufactured.
 *
 * PER BOARD: layer count, dimensions and stack-up describe a single PCB, so this is
 * filled once for every board in 1..boardsCount.
 *
 * Two payload shapes reach this endpoint and both are accepted, which is why almost
 * every group below is optional:
 *
 *  - What `PCBFabricationStage.tsx` actually posts today is
 *    `{ stageHandledBy, country, pcbConfig, fileData, remarks }` — a JLCPCB-style spec
 *    bag produced by the Gerber analyser, plus the archive it came from.
 *  - What `IPCBFabricationPayload` declares is a normalised split into
 *    `boardConfiguration` / `electricalAndSurface` / `viaAndDrillStructure`.
 *
 * The interface is where the form is going; `pcbConfig` is what it emits now, and the
 * repo's own fixture (boxbuildRequirementsAutofillSample.json) is in the second shape.
 * Requiring either group would reject real saved sections, so the schema requires only
 * the discriminator and lets the stage send whichever it has.
 */

/** Every dropzone this stage offers. All optional — a two-layer board has no stack-up. */
const filesSchema = z.strictObject({
  gerberFiles: fileRefList().optional(),
  panelArrayFile: fileRefList().optional(),
  drillFiles: fileRefList().optional(),
  pcbStackUpDocument: fileRefList().optional(),
  stepFile3D: fileRefList().optional(),
  impedanceRequirements: fileRefList().optional(),
});

const boardConfigurationSchema = z.strictObject({
  boardMaterial: z.string(),
  numberOfBoards: z.number().int().min(0),
  panelization: z.string(),
  materialType: z.string(),
  lengthMm: z.number().positive(),
  breadthMm: z.number().positive(),
  thickness: z.number().positive(),
  boardShape: z.string(),
  layers: z.number().int().positive(),
  surfaceFinish: z.string(),
  goldThickness: z.string(),
});

const electricalAndSurfaceSchema = z.strictObject({
  copperWeight: z.strictObject({ outer: z.string(), inner: z.string() }),
  minTraceWidth: z.string(),
  minDrillSize: z.string(),
  solderMaskColor: z.string(),
  silkscreenColor: z.string(),
  impedanceControl: z.strictObject({ enabled: z.boolean(), value: z.string() }),
});

const viaAndDrillStructureSchema = z.strictObject({
  viaCovering: z.string(),
  minDrillSize: z.string(),
  viaPlatingMethod: z.string(),
});

/**
 * The JLCPCB-shaped spec the Gerber analyser fills in. Deliberately open: its members are
 * a supplier's catalogue, not our domain — they change when the supplier's options change,
 * and a strict list here would start rejecting boards the day that happens. The stack-up
 * files are pulled out and typed because they are the one member that is ours: file
 * references, which must carry a `documents` id like every other attachment.
 */
const pcbConfigSchema = z.looseObject({
  stackUpFiles: fileRefList().optional(),
  inspectionReport: labelList().optional(),
});

export const pcbFabricationSchema = z.strictObject({
  stageHandledBy: stageHandledBySchema,
  files: filesSchema.optional(),
  boardConfiguration: boardConfigurationSchema.optional(),
  electricalAndSurface: electricalAndSurfaceSchema.optional(),
  viaAndDrillStructure: viaAndDrillStructureSchema.optional(),
  pcbConfig: pcbConfigSchema.optional(),
  // The Gerber archive the specs above were detected from. Singular, not a list: one board,
  // one package — a second one would mean a second board, which is a second section.
  fileData: fileRefSchema.optional(),
  country: z.string().optional(),
  remarks: freeText().optional(),
});

export type PcbFabricationInput = z.infer<typeof pcbFabricationSchema>;
