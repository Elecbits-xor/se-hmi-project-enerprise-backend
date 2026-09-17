import type { z } from 'zod';
import type {
  grnLineSchema,
  grnListSchema,
  grnSchema,
  grnSummarySchema,
} from './grn.schema.js';

/**
 * GRN domain types — inferred from the Zod schemas so the type, the runtime shape, and the OpenAPI
 * docs share one definition.
 */
export type Grn = z.infer<typeof grnSchema>;
export type GrnLine = z.infer<typeof grnLineSchema>;
export type GrnSummary = z.infer<typeof grnSummarySchema>;
export type GrnList = z.infer<typeof grnListSchema>;
