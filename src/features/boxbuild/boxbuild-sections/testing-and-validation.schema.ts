import { z } from '../../../shared/zod.js';
import {
  fileRefList,
  freeText,
  labelList,
  stageHandledBySchema,
} from './common.schema.js';

/**
 * Testing & Validation — how the finished unit is proved good before it ships.
 *
 * PROJECT-LEVEL: these tests are run on the assembled product, not on a bare board (the
 * per-board electrical checks live in `pcbAssembly.inspectionAndTesting`), so it is
 * filled once.
 */

const filesSchema = z.strictObject({
  testPlan: fileRefList(),
  testFixtureDesign: fileRefList().optional(),
  passFailCriteria: fileRefList().optional(),
});

export const testingAndValidationSchema = z.strictObject({
  stageHandledBy: stageHandledBySchema,
  files: filesSchema,
  testingTypes: labelList(),
  // A string, not a number: the box takes "34", "<0.5%" and "1 in 1000" alike.
  acceptableFailureRate: z.string(),
  // Either a named AQL level ('aql-2') or whatever the customer typed under 'custom', so
  // the two collapse to one string by the time it reaches us.
  sampleSize: z.string(),
  certificationTesting: labelList(),
  testJigResponsibility: z.string(),
  testReportFormat: z.string().optional(),
  customTestRequirements: freeText().optional(),
});

export type TestingAndValidationInput = z.infer<typeof testingAndValidationSchema>;
