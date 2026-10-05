import type { z } from 'zod';
import type {
  inwardDiscrepancySchema,
  inwardDocumentSchema,
  inwardLineSchema,
  inwardListSchema,
  inwardPhotoSchema,
  inwardSchema,
  inwardSummarySchema,
} from './inward.schema.js';

/**
 * Receiving domain types — inferred from the Zod schemas so the type, the runtime shape, and
 * the OpenAPI docs share one definition.
 */
export type Inward = z.infer<typeof inwardSchema>;
export type InwardLine = z.infer<typeof inwardLineSchema>;
export type InwardDiscrepancy = z.infer<typeof inwardDiscrepancySchema>;
export type InwardDocument = z.infer<typeof inwardDocumentSchema>;
export type InwardPhoto = z.infer<typeof inwardPhotoSchema>;
export type InwardSummary = z.infer<typeof inwardSummarySchema>;
export type InwardList = z.infer<typeof inwardListSchema>;
