import type { z } from 'zod';
import type {
  catalogueRequestApprovalSchema,
  catalogueRequestListSchema,
  catalogueRequestSchema,
} from './catalogue-request.schema.js';

/**
 * Catalogue-request domain types — inferred from the Zod schemas, so the type, the runtime shape
 * and the OpenAPI document share one definition.
 */
export type CatalogueRequest = z.infer<typeof catalogueRequestSchema>;
export type CatalogueRequestList = z.infer<typeof catalogueRequestListSchema>;
export type CatalogueRequestApproval = z.infer<typeof catalogueRequestApprovalSchema>;
