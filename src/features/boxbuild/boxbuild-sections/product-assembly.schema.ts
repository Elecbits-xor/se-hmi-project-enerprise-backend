import { z } from '../../../shared/zod.js';
import {
  fileRefList,
  freeText,
  labelList,
  stageHandledBySchema,
} from './common.schema.js';

/**
 * Product Assembly — putting the boards, the enclosure and the harness together into the
 * finished unit.
 *
 * PROJECT-LEVEL: it is the step that consumes every board at once, so it is filled once.
 * `numberOfSubAssemblies` is what carries the multi-board detail here.
 */

const filesSchema = z.strictObject({
  assemblySop: fileRefList(),
  explodedView: fileRefList(),
  wiringDiagram: fileRefList(),
});

/**
 * `stageHandledBy` is hard-coded to BY_CUSTOMER by ProductAssemblyStage.tsx today — final
 * assembly is not a service Elecbits offers on this form yet. It is still required and
 * still stored on the row, so the day that changes the column already answers "who is
 * assembling this" without a migration or a backfill.
 */
export const productAssemblySchema = z.strictObject({
  stageHandledBy: stageHandledBySchema,
  files: filesSchema,
  numberOfSubAssemblies: z.number().int().min(0),
  totalUnits: z.number().int().min(0),
  assemblyComponents: labelList(),
  environmentRequirements: labelList().optional(),
  // Strings, not numbers: the boxes take "345 g", "554" and "120x80x30mm" alike, and the
  // unit is part of what the customer means.
  finalProductWeight: z.string(),
  finalProductDimensions: z.string(),
  postAssemblyVerification: labelList().optional(),
  specialRequirements: freeText().optional(),
});

export type ProductAssemblyInput = z.infer<typeof productAssemblySchema>;
