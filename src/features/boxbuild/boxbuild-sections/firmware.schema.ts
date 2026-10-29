import { z } from '../../../shared/zod.js';
import {
  fileRefList,
  freeText,
  labelList,
  stageHandledBySchema,
} from './common.schema.js';

/**
 * Firmware Programming — what is flashed onto one board, and how it is verified.
 *
 * PER BOARD, AND OPT-IN: this is the one section the customer can narrow. A project
 * starts with every board selected. A product can carry one MCU board and three passive
 * or interface boards, so the customer drops the boards that do not get firmware
 * (PUT …/firmware-boards) and then fills one of these per board still selected. Saving
 * this for a board outside that selection is a 409, and submission does not ask for it
 * — see boxbuild.service.ts.
 */

const filesSchema = z.strictObject({
  firmwareBinary: fileRefList(),
  programmingSop: fileRefList().optional(),
  fctTestScript: fileRefList().optional(),
  // Only meaningful when `bootVerificationMethod` is 'custom'; the stage omits it otherwise.
  bootVerificationScript: fileRefList().optional(),
});

export const firmwareSchema = z.strictObject({
  stageHandledBy: stageHandledBySchema,
  files: filesSchema,
  microcontroller: freeText().optional(),
  // Free-form rather than an enum: the interface list ('jtag', 'swd', 'others', …) is a UI
  // convenience and the stage already lets the customer type past it via the field below.
  programmingInterface: z.string(),
  programmingInterfaceOther: z.string().optional(),
  programmingTool: z.string(),
  firmwareVersion: freeText().optional(),
  // A string, not a number: the box collects "23", "~40s", "2 min" interchangeably.
  programmingTimePerUnit: z.string().optional(),
  bootVerificationMethod: z.string(),
  bootVerificationCustomNotes: z.string().optional(),
  /**
   * Dropped from the UI in favour of `files.bootVerificationScript`, still accepted so a
   * section saved before that change can be read back and re-saved unchanged.
   */
  bootVerificationScriptType: z.string().optional(),
  // These two are absent until the customer answers: requirements can be saved incomplete.
  onBoardProgramming: z.boolean().optional(),
  fctScope: labelList(),
  otaUpdateSupport: z.boolean().optional(),
  uniqueIdFlashing: z.boolean().optional(),
  specialInstructions: freeText().optional(),
});

export type FirmwareInput = z.infer<typeof firmwareSchema>;
