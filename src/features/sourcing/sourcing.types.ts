import type { z } from 'zod';
import type {
  generateMaterialCodesResponseSchema,
  ownProjectSchema,
  projectSchema,
  quotationsResponseSchema,
  selectionsResultSchema,
  setLineCategoryResponseSchema,
  sourcingTimelineSchema,
  vendorSourcingTimelineSchema,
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
export type SetLineCategoryResult = z.infer<typeof setLineCategoryResponseSchema>;
export type GenerateMaterialCodesResult = z.infer<
  typeof generateMaterialCodesResponseSchema
>;
export type VendorTotals = z.infer<typeof vendorTotalsSchema>;
export type SourcingTimeline = z.infer<typeof sourcingTimelineSchema>;
export type VendorSourcingTimeline = z.infer<typeof vendorSourcingTimelineSchema>;
