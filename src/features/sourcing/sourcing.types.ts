import type { z } from 'zod';
import type {
  ownProjectSchema,
  projectSchema,
  quotationsResponseSchema,
  selectionsResultSchema,
  vendorTotalsSchema,
} from './sourcing.schema.js';

/**
 * Component-sourcing domain types — inferred from the Zod schema so the type,
 * runtime shape, and OpenAPI docs share one definition.
 */
export type Project = z.infer<typeof projectSchema>;
export type OwnProject = z.infer<typeof ownProjectSchema>;
export type Quotations = z.infer<typeof quotationsResponseSchema>;
export type SelectionsResult = z.infer<typeof selectionsResultSchema>;
export type VendorTotals = z.infer<typeof vendorTotalsSchema>;
