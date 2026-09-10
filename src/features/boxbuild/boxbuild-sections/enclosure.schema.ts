import { z } from '../../../shared/zod.js';
import {
  fileRefList,
  freeText,
  labelList,
  stageHandledBySchema,
} from './common.schema.js';

/**
 * Enclosure — the housing the finished product ships in.
 *
 * PROJECT-LEVEL: one box holds every board, so this is filled once however many PCBs the
 * product has. Sent to a board path it is a 400.
 */

const filesSchema = z.strictObject({
  cadFile: fileRefList(),
  manufacturingDrawings: fileRefList(),
  referenceImages: fileRefList().optional(),
  logoPlacementFile: fileRefList().optional(),
});

const labelingSchema = z.strictObject({
  logoMarking: z.string(),
  logoMarkingOther: z.string().optional(),
  brandingArtwork: fileRefList().optional(),
});

/**
 * Five fields here follow the same "preset or `custom` plus free text" pattern
 * (`manufacturingProcess`, `material`, `surfaceFinish`, `ipRating`, `fireRetardancy`,
 * and `labeling.logoMarking`). They are NOT discriminated unions: Zod allows one
 * discriminator per union and there are six candidates, so pairing them off would mean
 * six nested unions for a rule the UI already enforces. The preset lists themselves stay
 * free-form strings — they are a materials catalogue that grows without a deploy.
 *
 * `stageHandledBy` toggles the label, not the shape (EnclosureStage.tsx emits the same
 * field set on both branches), so it is a plain enum here and a queryable column on the
 * row — the same call PCB Assembly and PCB Fabrication make.
 */
export const enclosureSchema = z.strictObject({
  stageHandledBy: stageHandledBySchema,
  files: filesSchema,
  manufacturingProcess: z.string(),
  manufacturingProcessOther: z.string().optional(),
  material: z.string(),
  materialOther: z.string().optional(),
  surfaceFinish: z.string(),
  surfaceFinishOther: z.string().optional(),
  pantone: freeText().optional(),
  ipRating: z.string(),
  ipRatingOther: z.string().optional(),
  fireRetardancy: z.string().optional(),
  fireRetardancyOther: z.string().optional(),
  numberOfParts: z.number().int().min(0),
  quantity: z.number().int().min(0),
  insertRequirements: labelList(),
  insertRequirementScopes: labelList().optional(),
  labeling: labelingSchema,
  additionalNotes: freeText().optional(),
});

export type EnclosureInput = z.infer<typeof enclosureSchema>;
