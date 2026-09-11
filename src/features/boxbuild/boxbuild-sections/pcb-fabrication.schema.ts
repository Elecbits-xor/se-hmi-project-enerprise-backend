import { z } from '../../../shared/zod.js';
import {
  fileRefList,
  fileRefSchema,
  freeText,
  labelList,
  stageHandledBySchema,
  type FileRef,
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

/**
 * Just enough of a saved payload to find its Gerber, and nothing else.
 *
 * Loose, and not `pcbFabricationSchema` itself, on purpose: this runs against rows that
 * were written months ago, and a row that no longer satisfies the full schema should
 * still be able to say which board it is. Narrowing the parse to the two fields that
 * matter means an unrelated drift elsewhere in the payload cannot blank out the answer.
 */
const gerberCarrierSchema = z.looseObject({
  files: z.looseObject({ gerberFiles: z.array(fileRefSchema).optional() }).optional(),
  fileData: fileRefSchema.optional(),
});

/**
 * The Gerber package a saved pcbFabrication row carries, wherever that row put it.
 *
 * The two shapes described above name it differently — the normalised one lists it under
 * `files.gerberFiles`, while what the stage posts today is the single `fileData` archive
 * the analyser read — so anyone asking "which board is this?" would otherwise have to
 * know both. The fork is resolved here, beside the two fields, rather than in each
 * caller. Empty when the board's fab form has no Gerber yet, which is a real state: the
 * board exists and can still be chosen, it just has no filename to show beside it.
 */
export const gerberFilesFrom = (data: unknown): FileRef[] => {
  const parsed = gerberCarrierSchema.safeParse(data);
  if (!parsed.success) return [];

  const { files, fileData } = parsed.data;
  if (files?.gerberFiles && files.gerberFiles.length > 0) return files.gerberFiles;
  return fileData ? [fileData] : [];
};
